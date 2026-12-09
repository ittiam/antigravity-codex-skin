import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createWorktree,
  detectGitContext,
  inspectWorktreeDiff,
  mergeWorktree,
  removeWorktree,
} from '../daemon/commander/worktree.mjs';

const execFileAsync = promisify(execFile);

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

async function initRepoWithCommit() {
  const root = await makeTempDir('ac-wt-test-');
  const repoDir = path.join(root, 'repo');
  const worktreeBase = path.join(root, 'worktrees');
  await mkdir(repoDir, { recursive: true });
  await git(['init'], repoDir);
  await git(['config', 'user.name', 'Tester'], repoDir);
  await git(['config', 'user.email', 'tester@example.com'], repoDir);
  await writeFile(path.join(repoDir, 'README.md'), 'hello\nline2\nline3\n', 'utf8');
  await git(['add', '.'], repoDir);
  await git(['commit', '-m', 'init'], repoDir);
  return { repoDir, worktreeBase };
}

test.afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
});

test('returns non-git gracefully for plain directories', async () => {
  const plain = await makeTempDir('ac-plain-');
  const ctx = await detectGitContext(plain);
  assert.equal(ctx.isGitRepo, false);
  assert.ok(ctx.reason);
});

test('creates isolated worktree, inspects tracked + untracked diff, and merges cleanly via 3-way apply', async () => {
  const { repoDir, worktreeBase } = await initRepoWithCommit();
  const wt = await createWorktree(repoDir, 'task-001', worktreeBase);
  assert.equal(existsSync(wt.worktreePath), true);

  // Modify existing file and create an untracked file inside worktree
  await writeFile(path.join(wt.worktreePath, 'README.md'), 'hello\nupdated line2\nline3\n', 'utf8');
  await writeFile(path.join(wt.worktreePath, 'new-file.ts'), 'export const x = 42;\n', 'utf8');

  const diff = await inspectWorktreeDiff(wt.worktreePath, { baseSha: wt.baseSha });
  assert.deepEqual(diff.changedFiles.map((f) => f.path).sort(), ['README.md', 'new-file.ts']);
  assert.ok(diff.diffPreview.includes('updated line2'));
  assert.ok(diff.diffPreview.includes('export const x = 42;'));

  const merged = await mergeWorktree(wt, 'apply');
  assert.equal(merged.ok, true);
  assert.equal(merged.merged, true);
  assert.equal(existsSync(wt.worktreePath), false);

  const readmeMain = await readFile(path.join(repoDir, 'README.md'), 'utf8');
  const newMain = await readFile(path.join(repoDir, 'new-file.ts'), 'utf8');
  assert.ok(readmeMain.includes('updated line2'));
  // Windows 下 git apply --3way 会按 core.autocrlf 写出 CRLF，比较时归一化换行
  assert.equal(newMain.replace(/\r\n/g, '\n'), 'export const x = 42;\n');
});

test('preserves worktree and leaves main repo untouched on conflict', async () => {
  const { repoDir, worktreeBase } = await initRepoWithCommit();
  const wt = await createWorktree(repoDir, 'task-conflict', worktreeBase);

  await writeFile(path.join(wt.worktreePath, 'README.md'), 'worker change\nline2\nline3\n', 'utf8');
  await writeFile(path.join(repoDir, 'README.md'), 'main repo conflicting change\nline2\nline3\n', 'utf8');
  await git(['add', 'README.md'], repoDir);
  await git(['commit', '-m', 'main conflict'], repoDir);

  const res = await mergeWorktree(wt, 'apply');
  assert.equal(res.ok, false);
  assert.equal(res.merged, false);
  assert.equal(res.conflict, true);
  assert.equal(existsSync(wt.worktreePath), true);

  const mainContent = await readFile(path.join(repoDir, 'README.md'), 'utf8');
  assert.ok(mainContent.includes('main repo conflicting change'));

  await removeWorktree(wt);
  assert.equal(existsSync(wt.worktreePath), false);
});
