// commander.* RPC 端点测试：fake 适配器注入，覆盖 dispatch→wait→approval→diff→merge→discard
// 全链路、settings 更新往返、未知方法报错、runtime.list 结构与 file-bridge 接线。
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createCommanderEngine } from '../daemon/commander/rpc.mjs';
import { startFileBridge } from '../daemon/file-bridge.mjs';

const execFileAsync = promisify(execFile);
/** @type {string[]} */
const tempDirs = [];

async function makeTempDir(prefix) {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function initRepo() {
  const dir = await makeTempDir('ac-rpc-repo-');
  await execFileAsync('git', ['init'], { cwd: dir, windowsHide: true });
  await execFileAsync('git', ['config', 'user.name', 'Tester'], { cwd: dir, windowsHide: true });
  await execFileAsync('git', ['config', 'user.email', 'tester@example.com'], { cwd: dir, windowsHide: true });
  await writeFile(path.join(dir, 'base.txt'), 'init\n', 'utf8');
  await execFileAsync('git', ['add', '.'], { cwd: dir, windowsHide: true });
  await execFileAsync('git', ['commit', '-m', 'init'], { cwd: dir, windowsHide: true });
  return dir;
}

/** 带 onPermissionRequest 支持的最小 FakeAdapter。 */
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

/**
 * 创建引擎并把其 registry 的工厂替换为 fake 工厂（factory 是实例属性，可安全替换）。
 * @param {string} dataDir
 */
async function setUpEngine(dataDir) {
  const engine = await createCommanderEngine({ dataDir });
  engine.registry.factory = (config) => new FakeAdapter(config);
  // 缓存里的适配器是旧工厂建的，清掉让下次 getAdapter 重建
  for (const id of [...engine.registry.adapters.keys()]) {
    engine.registry.adapters.delete(id);
  }
  return engine;
}

describe('commander rpc', () => {
  it('returns presets, unknown-method error, and singleton engine caching', async () => {
    const dataDir = await makeTempDir('ac-rpc-data-');
    const engine = await setUpEngine(dataDir);

    const presets = await engine.handleCommanderRpc('presets.list');
    assert.equal(presets.ok, true);
    assert.ok(Array.isArray(presets.data));
    assert.ok(presets.data.length > 0);
    assert.ok(presets.data.every((a) => a.id && typeof a.id === 'string'));

    const unknown = await engine.handleCommanderRpc('nope.notHere');
    assert.equal(unknown.ok, false);
    assert.equal(unknown.error, 'Unknown method nope.notHere for commander.');

    // 单例缓存：同 dataDir 两次创建得到同一 engine
    const again = await createCommanderEngine({ dataDir });
    assert.equal(again, engine);
  });

  it('round-trips permission settings via partial patch', async () => {
    const dataDir = await makeTempDir('ac-rpc-settings-');
    const engine = await setUpEngine(dataDir);

    const before = await engine.handleCommanderRpc('permissions.settings', {
      patch: { defaultPermission: 'full-access' },
    });
    assert.equal(before.ok, true);
    assert.equal(before.data.defaultPermission, 'full-access');

    // 部分更新：不携带其余字段时原值保持
    const after = await engine.handleCommanderRpc('permissions.settings', {
      patch: { defaultWaitMs: 1234 },
    });
    assert.equal(after.ok, true);
    assert.equal(after.data.defaultPermission, 'full-access');
    assert.equal(after.data.defaultWaitMs, 1234);

    // 非法 defaultAgentId 报错文案来自 store
    const bad = await engine.handleCommanderRpc('permissions.settings', {
      patch: { defaultAgentId: 'ghost' },
    });
    assert.equal(bad.ok, false);
    assert.match(bad.error, /Unknown defaultAgentId/);
  });

  it('runtime.list returns settings/agents/activeTasks/pendingApprovals', async () => {
    const dataDir = await makeTempDir('ac-rpc-rt-');
    const engine = await setUpEngine(dataDir);

    const res = await engine.handleCommanderRpc('runtime.list', {});
    assert.equal(res.ok, true);
    assert.ok(res.data.settings && typeof res.data.settings.defaultAgentId === 'string');
    assert.ok(Array.isArray(res.data.agents));
    assert.ok(Array.isArray(res.data.activeTasks));
    assert.ok(Array.isArray(res.data.pendingApprovals));

    const dashboard = await engine.handleCommanderRpc('dashboard.get', { tab: 'agents' });
    assert.equal(dashboard.ok, true);
    assert.equal(dashboard.data.initialTab, 'agents');
    assert.ok(Array.isArray(dashboard.data.tasks));

    const missing = await engine.handleCommanderRpc('task.status', { taskId: 'tsk_missing' });
    assert.equal(missing.ok, false);
    assert.match(missing.error, /Unknown taskId/);
  });

  it('runs dispatch→wait→approval→diff→merge→discard full chain', async () => {
    const dataDir = await makeTempDir('ac-rpc-chain-');
    const repoDir = await initRepo();
    const engine = await setUpEngine(dataDir);

    // 无审批链路：SLOW 任务 dispatch(短等待) → wait → diff → merge
    const dispatched = await engine.handleCommanderRpc('task.dispatch', {
      input: { prompt: 'SLOW task', cwd: repoDir, waitMs: 50 },
    });
    assert.equal(dispatched.ok, true);
    assert.equal(dispatched.data.status, 'running');
    const taskId = dispatched.data.taskId;

    const waited = await engine.handleCommanderRpc('task.wait', { taskId, waitMs: 20000 });    assert.equal(waited.ok, true);
    assert.equal(waited.data.status, 'completed');
    assert.equal(waited.data.outputText, 'slow done');

    const diff = await engine.handleCommanderRpc('task.diff', { taskId });
    assert.equal(diff.ok, true);
    assert.ok(diff.data.diff.diffPreview.includes('slow.txt') || diff.data.diff.changedFiles.length > 0);

    const merged = await engine.handleCommanderRpc('task.merge', { taskId });
    assert.equal(merged.ok, true);
    assert.equal(merged.data.merged, true);

    const status = await engine.handleCommanderRpc('task.status', { taskId });
    assert.equal(status.ok, true);
    assert.equal(status.data.task.worktreeState, 'merged');

    // 审批链路：full-access 下 DANGEROUS → waiting_approval → resolve(幂等) → discard
    await engine.handleCommanderRpc('permissions.settings', {
      patch: { defaultPermission: 'full-access' },
    });
    const paused = await engine.handleCommanderRpc('task.dispatch', {
      input: { prompt: 'DANGEROUS', cwd: repoDir, waitMs: 5000 },
    });
    assert.equal(paused.ok, true);
    assert.equal(paused.data.status, 'waiting_approval');
    const approvalId = paused.data.pendingApprovals[0].approvalId;

    const runtime = await engine.handleCommanderRpc('runtime.list', {});
    assert.ok(runtime.data.activeTasks.some((t) => t.taskId === paused.data.taskId));
    assert.ok(runtime.data.pendingApprovals.some((p) => p.approvalId === approvalId));

    const first = await engine.handleCommanderRpc('approval.resolve', {
      approvalId,
      decision: 'allow',
    });
    assert.equal(first.ok, true);
    assert.equal(first.data.alreadyResolved, false);

    const second = await engine.handleCommanderRpc('approval.resolve', {
      approvalId,
      decision: 'deny',
    });
    assert.equal(second.ok, true);
    assert.equal(second.data.alreadyResolved, true);
    assert.equal(second.data.decision, 'allow');

    const finished = await engine.handleCommanderRpc('task.wait', {
      taskId: paused.data.taskId,
      waitMs: 20000,
    });
    assert.equal(finished.data.status, 'completed');

    const discarded = await engine.handleCommanderRpc('task.discard', {
      taskId: paused.data.taskId,
    });
    assert.equal(discarded.ok, true);
    assert.equal(discarded.data.worktreeState, 'discarded');
    assert.equal(existsSync(discarded.data.worktree.worktreePath), false);
  });

  it('forwards commander.* methods through the file bridge', async () => {
    const dataDir = await makeTempDir('ac-rpc-bridge-');
    const bridge = await startFileBridge({ dataDir });
    tempDirs.push(bridge.dataDir);

    /** @param {string} method @param {unknown} params */
    const post = (method, params) =>
      new Promise((resolve, reject) => {
        const body = JSON.stringify({ method, params });
        const req = http.request(
          {
            host: '127.0.0.1',
            port: bridge.port,
            method: 'POST',
            path: '/',
            headers: {
              'content-type': 'application/json',
              'x-ag-forest-token': bridge.token,
            },
          },
          (res) => {
            let raw = '';
            res.setEncoding('utf8');
            res.on('data', (chunk) => (raw += chunk));
            res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(raw) }));
          },
        );
        req.on('error', reject);
        req.end(body);
      });

    try {
      const res = await post('commander.presets.list', {});
      assert.equal(res.status, 200);
      assert.equal(res.body.ok, true);
      assert.ok(res.body.data.length > 0);

      const unknown = await post('commander.nope', {});
      assert.equal(unknown.body.ok, false);
      assert.match(unknown.body.error, /Unknown method nope for commander/);

      // 既有 file.* 行为不受影响
      const err = await post('file.path', { uri: 'file:///definitely/not/here' });
      assert.equal(err.body.ok, false);
    } finally {
      await bridge.close();
    }
  });
});
