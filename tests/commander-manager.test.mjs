// 1:1 改写自上游 tests/task-manager.test.ts（vitest → node:test + node:assert/strict）。
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AdapterRegistry } from '../daemon/commander/adapters/registry.mjs';
import { ConfigStore } from '../daemon/commander/store.mjs';
import { clampWaitMs, TaskManager } from '../daemon/commander/manager.mjs';

const execFileAsync = promisify(execFile);
/** @type {string[]} */
const tempDirs = [];

async function makeTempDir(prefix) {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function git(args, cwd) {
  const { stdout } = await execFileAsync('git', args, { cwd, windowsHide: true });
  return stdout.trim();
}

async function initRepo() {
  const dir = await makeTempDir('ac-tm-repo-');
  await git(['init'], dir);
  await git(['config', 'user.name', 'Tester'], dir);
  await git(['config', 'user.email', 'tester@example.com'], dir);
  await writeFile(path.join(dir, 'base.txt'), 'init\n', 'utf8');
  await git(['add', '.'], dir);
  await git(['commit', '-m', 'init'], dir);
  return dir;
}

class FakeAdapter {
  /** @type {import('../daemon/commander/types.mjs').AgentConfig} */
  config;
  /** @private */ counter = 0;

  constructor(config) {
    this.config = config;
  }

  isConnected() {
    return true;
  }

  async probe() {
    return {
      installed: true,
      connected: true,
      models: [{ value: 'model-a', name: 'Model A' }],
      currentModel: 'model-a',
      reasoningOptions: [],
      probedAt: Date.now(),
    };
  }

  async runTurn(request, callbacks) {
    this.counter += 1;
    const sessionId = request.sessionId ?? `ses_${this.counter}`;
    callbacks.onSessionCreated?.(sessionId);

    if (request.prompt.includes('SLOW')) {
      await new Promise((r) => setTimeout(r, 180));
      await writeFile(path.join(request.cwd, 'slow.txt'), 'slow ok\n', 'utf8');
      return { sessionId, stopReason: 'end_turn', outputText: 'slow done' };
    }

    if (request.prompt.includes('DANGEROUS')) {
      const ac = new AbortController();
      callbacks.onToolCall?.({
        callId: 'call_danger',
        title: 'bash',
        status: 'in_progress',
        rawInput: { command: 'git push origin main' },
        startedAt: Date.now(),
      });
      const decision = await callbacks.onPermissionRequest(
        {
          sessionId,
          toolCallId: 'call_danger',
          toolName: 'bash',
          rawInput: { command: 'git push origin main' },
          options: [
            { optionId: 'allow-once', name: 'Allow', kind: 'allow_once' },
            { optionId: 'reject-once', name: 'Deny', kind: 'reject_once' },
          ],
        },
        ac.signal,
      );
      callbacks.onToolResult?.('call_danger', decision === 'allow' ? 'completed' : 'failed');
      return {
        sessionId,
        stopReason: 'end_turn',
        outputText: decision === 'allow' ? 'pushed' : 'blocked',
      };
    }

    if (request.prompt.includes('FILE_B')) {
      await writeFile(path.join(request.cwd, 'b.txt'), 'from B\n', 'utf8');
      return { sessionId, stopReason: 'end_turn', outputText: 'wrote b' };
    }

    if (request.prompt.includes('REWORK')) {
      await writeFile(path.join(request.cwd, 'a.txt'), 'reworked A\n', 'utf8');
      return { sessionId, stopReason: 'end_turn', outputText: 'reworked a' };
    }

    await writeFile(path.join(request.cwd, 'a.txt'), 'from A\n', 'utf8');
    return { sessionId, stopReason: 'end_turn', outputText: 'wrote a' };
  }

  async cancel() {}
  async closeSession() {}
  async dispose() {}
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('TaskManager', () => {
  it('clamps waitMs cleanly without dropping fast/zero/max bounds', () => {
    assert.equal(clampWaitMs(undefined, 120000), 120000);
    assert.equal(clampWaitMs(0, 120000), 0);
    assert.equal(clampWaitMs(10, 120000), 50);
    assert.equal(clampWaitMs(300000, 120000), 150000);
  });

  it('supports background wait continuation, parallel worktree isolation, rework, and merge', async () => {
    const dataDir = await makeTempDir('ac-tm-data-');
    const repoDir = await initRepo();
    const store = new ConfigStore(dataDir);
    await store.load();
    const registry = new AdapterRegistry(store, (cfg) => new FakeAdapter(cfg));
    const manager = new TaskManager(store, registry);
    await manager.load();

    // 1. Timeout yields running task without aborting, then waitTask collects completion
    const slowInitial = await manager.dispatchTask({
      prompt: 'SLOW task',
      cwd: repoDir,
      waitMs: 50,
    });
    assert.equal(slowInitial.status, 'running');

    const slowFinal = await manager.waitTask(slowInitial.taskId, 5000);
    assert.equal(slowFinal.status, 'completed');
    assert.equal(slowFinal.outputText, 'slow done');
    assert.ok(slowFinal.worktree?.worktreePath);

    // 2. Parallel fan-out + sequential merge of both worktrees
    const [t1, t2] = await Promise.all([
      manager.dispatchTask({ prompt: 'FILE_A', cwd: repoDir, waitMs: 0 }),
      manager.dispatchTask({ prompt: 'FILE_B', cwd: repoDir, waitMs: 0 }),
    ]);
    const [r1, r2] = await Promise.all([
      manager.waitTask(t1.taskId, 5000),
      manager.waitTask(t2.taskId, 5000),
    ]);
    assert.equal(r1.status, 'completed');
    assert.equal(r2.status, 'completed');
    assert.notEqual(r1.worktree?.worktreePath, r2.worktree?.worktreePath);

    // Rework on r1 using same sessionId must reuse r1's worktree!
    const rework = await manager.dispatchTask({
      prompt: 'REWORK a.txt',
      cwd: repoDir,
      sessionId: r1.sessionId,
      waitMs: 5000,
    });
    assert.equal(rework.effectiveCwd, r1.worktree?.worktreePath);
    assert.equal(rework.status, 'completed');

    const mergeSlow = await manager.mergeTask(slowFinal.taskId);
    const merge1 = await manager.mergeTask(rework.taskId);
    const merge2 = await manager.mergeTask(r2.taskId);
    assert.equal(mergeSlow.merged, true);
    assert.equal(merge1.merged, true);
    assert.equal(merge2.merged, true);

    // Windows 上 git apply --3way 落盘为 CRLF，断言前归一化换行符
    const norm = (s) => s.replace(/\r\n/g, '\n');
    assert.equal(norm(await readFile(path.join(repoDir, 'slow.txt'), 'utf8')), 'slow ok\n');
    assert.equal(norm(await readFile(path.join(repoDir, 'a.txt'), 'utf8')), 'reworked A\n');
    assert.equal(norm(await readFile(path.join(repoDir, 'b.txt'), 'utf8')), 'from B\n');
  });

  it('pauses on high-risk permission, resolves idempotently across dual channels, and supports discard', async () => {
    const dataDir = await makeTempDir('ac-tm-data2-');
    const repoDir = await initRepo();
    const store = new ConfigStore(dataDir);
    await store.load();
    await store.updateSettings({ defaultPermission: 'full-access' });

    const registry = new AdapterRegistry(store, (cfg) => new FakeAdapter(cfg));
    const manager = new TaskManager(store, registry);
    await manager.load();

    const paused = await manager.dispatchTask({
      prompt: 'DANGEROUS',
      cwd: repoDir,
      waitMs: 5000,
    });
    assert.equal(paused.status, 'waiting_approval');
    assert.equal(paused.pendingApprovals.length, 1);
    const approvalId = paused.pendingApprovals[0].approvalId;

    const firstResolve = await manager.resolveApproval(approvalId, 'allow');
    assert.equal(firstResolve.alreadyResolved, false);

    // Duplicate click / model call must be idempotent
    const secondResolve = await manager.resolveApproval(approvalId, 'deny');
    assert.equal(secondResolve.alreadyResolved, true);
    assert.equal(secondResolve.decision, 'allow');

    const finished = await manager.waitTask(paused.taskId, 5000);
    assert.equal(finished.status, 'completed');
    assert.equal(finished.outputText, 'pushed');

    const discarded = await manager.discardTask(finished.taskId);
    assert.equal(discarded.worktreeState, 'discarded');
    assert.equal(existsSync(discarded.worktree.worktreePath), false);

    // Verify ConfigStore persistence across fresh instance
    const reloaded = new ConfigStore(dataDir);
    const loadedSettings = await reloaded.load();
    assert.equal(loadedSettings.defaultPermission, 'full-access');
  });
});
