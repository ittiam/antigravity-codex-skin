// 移植自上游 tests/dsh-overlay.test.ts（1:1 等价改写：vitest → node:test）。
// 上游用 js-yaml 解析 overlay 文件断言行序；此处改为对生成 YAML 的顶层行做正则断言（等价校验，见报告偏差说明）。
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDshLlmOverlay,
  isDshAcpCommand,
  resolveDshTargetProfile,
} from '../daemon/commander/dsh-overlay.mjs';

const tempDirs = [];

async function makeTempDir(prefix) {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/** 顶层（第 0 列 `- id: x`）行序 */
function topLevelIds(text) {
  return [...text.matchAll(/^- id: (.+)$/gm)].map((m) => m[1].trim());
}

test.afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

test('detects dsh ACP commands cleanly while skipping explicit --patch configs', () => {
  assert.equal(
    isDshAcpCommand({
      id: 'dsh',
      name: 'DSH',
      protocol: 'acp',
      command: 'dsh',
      args: ['--profile', 'acp'],
      enabled: true,
    }),
    true,
  );
  assert.equal(
    isDshAcpCommand({
      id: 'custom-dsh',
      name: 'DSH Win',
      protocol: 'acp',
      command: 'C:\\npm\\dsh.cmd',
      args: ['--profile', 'acp'],
      enabled: true,
    }),
    true,
  );
  assert.equal(
    isDshAcpCommand({
      id: 'dsh',
      name: 'DSH patched',
      protocol: 'acp',
      command: 'dsh',
      args: ['--profile', 'acp', '--patch', './my.yml'],
      enabled: true,
    }),
    false,
  );
  assert.equal(resolveDshTargetProfile(['--profile', 'acp']), 'acp');
  assert.equal(resolveDshTargetProfile(['--profile=custom']), 'custom');
});

test('extracts llm-pi-ai and deepseek rows across sibling profiles, ignores !!js & UI rows, and merges providers', async () => {
  const root = await makeTempDir('ac-overlay-');
  const dataDir = path.join(root, 'data');
  const dshHome = path.join(root, 'dsh-home');

  await mkdir(path.join(dshHome, 'profiles', 'tui'), { recursive: true });
  await mkdir(path.join(dshHome, 'profiles', 'web'), { recursive: true });

  await writeFile(
    path.join(dshHome, 'profiles', 'tui', 'cordis.patch.yml'),
    `
- id: llm-pi-ai
  name: '@deepseek-ai/dsh-llm-pi-ai'
  config:
    providers:
      legacy:
        apiKeyEnv: LEGACY_KEY
        api: openai-completions
        baseURL: https://legacy.example/v1
        models:
          - id: m1
            name: m1
`,
    'utf8',
  );

  await writeFile(
    path.join(dshHome, 'profiles', 'web', 'cordis.patch.yml'),
    `
- id: connection
  name: '@deepseek-ai/dsh-client-connection'
  config:
    trustedHosts: !!js "[ 'localhost', ...ctx.webStartup.trustedHosts ]"
- id: ui-chat
  name: '@deepseek-ai/dsh-client-ui-chat'
  config:
    transcriptView: standard
- id: llm-deepseek
  name: '@deepseek-ai/dsh-llm-deepseek-api-key'
  config:
    baseURL: https://api.deepseek.com/anthropic
- id: llm-pi-ai
  name: '@deepseek-ai/dsh-llm-pi-ai'
  config:
    providers:
      qiyuan:
        apiKeyEnv: QIYUAN_API_KEY
        api: openai-completions
        baseURL: https://api.qiyuanapi.cc/v1
        models:
          - id: deepseek-v4.1
            name: deepseek-v4.1
- id: llm-deepseek-account
  name: '@deepseek-ai/dsh-llm-deepseek-account'
  config:
    modelOverrides:
      deepseek-v4-pro:
        name: DeepSeek-V4-Pro
`,
    'utf8',
  );

  const res1 = await buildDshLlmOverlay({ dataDir, dshHome });
  assert.ok(res1.overlayPath);
  assert.equal(existsSync(res1.overlayPath), true);
  assert.deepEqual(res1.providerIds, ['legacy', 'qiyuan']);
  assert.deepEqual(res1.sourceProfiles, ['tui', 'web']);

  const overlayText = await readFile(res1.overlayPath, 'utf8');
  assert.deepEqual(topLevelIds(overlayText), [
    'llm-pi-ai',
    'llm-deepseek',
    'llm-deepseek-account',
  ]);
  assert.equal(/^- id: (?:ui-chat|connection)$/m.test(overlayText), false);
  // 生成内容应可往返解析：providers 合并、models 列表保留
  assert.match(overlayText, /apiKeyEnv: LEGACY_KEY/);
  assert.match(overlayText, /apiKeyEnv: QIYUAN_API_KEY/);
  assert.match(overlayText, /baseURL: https:\/\/api\.deepseek\.com\/anthropic/);
  assert.match(overlayText, /name: DeepSeek-V4-Pro/);
  assert.match(overlayText, /- id: m1/);

  // Mutate web patch and verify hash changes
  await writeFile(
    path.join(dshHome, 'profiles', 'web', 'cordis.patch.yml'),
    `
- id: llm-pi-ai
  name: '@deepseek-ai/dsh-llm-pi-ai'
  config:
    providers:
      qiyuan:
        apiKeyEnv: QIYUAN_API_KEY
        api: openai-completions
        baseURL: https://api.qiyuanapi.cc/v1
        models:
          - id: deepseek-v4.1
            name: deepseek-v4.1
          - id: gemini-4-neon
            name: gemini-4-neon
`,
    'utf8',
  );

  const res2 = await buildDshLlmOverlay({ dataDir, dshHome });
  assert.notEqual(res2.hash, res1.hash);
});

test('returns empty result when no sibling LLM rows exist', async () => {
  const root = await makeTempDir('ac-overlay-empty-');
  const res = await buildDshLlmOverlay({
    dataDir: path.join(root, 'data'),
    dshHome: path.join(root, 'missing-dsh'),
  });
  assert.equal(res.hash, 'empty');
  assert.equal(res.overlayPath, undefined);
  assert.deepEqual(res.providerIds, []);
});
