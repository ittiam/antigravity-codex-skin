// ConfigStore / presets 移植测试：用例自上游 store.ts / presets.ts / mcp/server.ts 的调用行为反推。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  AgentConfigSchema,
  ConfigStore,
  atomicWriteJson,
  createDefaultSettings,
  resolveDefaultDataDir,
} from '../daemon/commander/store.mjs';
import { BUILTIN_AGENT_PRESETS } from '../daemon/commander/presets.mjs';

const tempDir = async () => await mkdtemp(path.join(tmpdir(), 'cmdr-store-'));

test('presets 清单完整性：id/协议/命令合法且唯一，模板占位符均来自已知集合', () => {
  const ids = BUILTIN_AGENT_PRESETS.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const p of BUILTIN_AGENT_PRESETS) {
    assert.match(p.id, /^[a-zA-Z0-9_-]+$/);
    assert.equal(typeof p.name, 'string');
    assert.ok(p.name.length > 0);
    assert.ok(['acp', 'cli'].includes(p.protocol));
    assert.ok(p.command.length > 0);
    assert.equal(p.builtin, true);
    assert.equal(typeof p.enabled, 'boolean');
    if (p.protocol === 'cli') {
      assert.ok(['arg', 'stdin'].includes(p.cliOptions.promptVia));
      assert.ok(['text', 'ndjson'].includes(p.cliOptions.outputFormat));
      const allowed = new Set(['prompt', 'sessionId', 'model', 'permissionArgs', 'reasoningEffort']);
      for (const t of [...p.cliOptions.argsTemplate, ...(p.cliOptions.resumeArgsTemplate ?? [])]) {
        for (const m of t.matchAll(/\{\{(\w+)\}\}/g)) assert.ok(allowed.has(m[1]), `${p.id}: {{${m[1]}}}`);
      }
      if (p.cliOptions.promptVia === 'arg') {
        assert.ok(p.cliOptions.argsTemplate.includes('{{prompt}}'), `${p.id} 缺少 {{prompt}} 占位符`);
      }
    }
  }
  assert.ok(ids.includes('dsh') && ids.includes('claude-cli') && ids.includes('codex-cli') && ids.includes('gemini-cli'));
});

test('空目录 load() 写入默认配置，settings 为预设的深拷贝', async () => {
  const dir = await tempDir();
  const store = new ConfigStore(dir);
  const settings = await store.load();
  assert.equal(path.basename(store.configPath), 'config.json');
  assert.equal(settings.commanderEnabled, true);
  assert.equal(settings.defaultPermission, 'workspace-write');
  assert.equal(settings.defaultAgentId, 'dsh');
  assert.equal(settings.defaultWaitMs, 120000);
  assert.equal(settings.agents.length, BUILTIN_AGENT_PRESETS.length);
  assert.deepEqual(settings.agents[0], BUILTIN_AGENT_PRESETS[0]);
  assert.notEqual(settings.agents[0], BUILTIN_AGENT_PRESETS[0]);
  assert.notEqual(settings.agents[0].args, BUILTIN_AGENT_PRESETS[0].args);
  const onDisk = JSON.parse(await readFile(store.configPath, 'utf8'));
  assert.equal(onDisk.agents.length, BUILTIN_AGENT_PRESETS.length);
  await rm(dir, { recursive: true, force: true });
});

test('resolveDefaultDataDir：显式覆盖 / 未展开 ${VAR} 视为未设置 / Qoder host', () => {
  const home = path.resolve('/home-test');
  assert.equal(
    resolveDefaultDataDir({ env: { AGENT_COMMANDER_DATA_DIR: '/data/x' }, homeDir: home }),
    path.resolve('/data/x'),
  );
  assert.equal(
    resolveDefaultDataDir({ env: { PLUGIN_DATA: '${PLUGIN_DATA}' }, homeDir: home }),
    path.join(home, '.gemini', 'config', 'plugin-data', 'agent-commander'),
  );
  assert.equal(
    resolveDefaultDataDir({ env: { QODER_CONFIG_DIR: '/q/home' }, homeDir: home }),
    path.join('/q/home', 'plugins', 'data', 'agent-commander'),
  );
});

test('AgentConfigSchema：拒绝非法输入（issue 结构与文案同 zod），合法输入应用默认值并剥离未知键', () => {
  const bad = AgentConfigSchema.safeParse({ id: 'bad id', name: 'x', protocol: 'wsl', command: 'c', unknown: 1 });
  assert.equal(bad.success, false);
  const issues = JSON.parse(bad.error.message);
  assert.ok(issues.some((i) => i.code === 'invalid_string' && i.path.join('.') === 'id'));
  assert.ok(issues.some((i) => i.code === 'invalid_enum_value' && i.path[0] === 'protocol'));
  const ok = AgentConfigSchema.safeParse({ id: 'my-agent', name: 'My Agent', protocol: 'cli', command: 'foo', extra: true });
  assert.equal(ok.success, true);
  assert.deepEqual(ok.data.args, []);
  assert.equal(ok.data.enabled, true);
  assert.equal('extra' in ok.data, false);
});

test('saveAgent：非法输入抛 JSON 化 issue 错误；合法输入可保存/替换，builtin 标记按预设表归一', async () => {
  const dir = await tempDir();
  const store = new ConfigStore(dir);
  await store.load();
  await assert.rejects(() => store.saveAgent({ id: '', name: 'x', protocol: 'cli', command: 'c' }));
  await store.saveAgent({ id: 'custom', name: 'Custom', protocol: 'acp', command: 'mycli', args: ['--x'] });
  assert.equal(store.getAgent('custom').builtin, false);
  assert.deepEqual(store.getAgent('custom').args, ['--x']);
  await store.saveAgent({ id: 'custom', name: 'Custom2', protocol: 'acp', command: 'mycli' });
  assert.equal(store.getSettings().agents.length, BUILTIN_AGENT_PRESETS.length + 1);
  assert.equal(store.getAgent('custom').name, 'Custom2');
  await rm(dir, { recursive: true, force: true });
});

test('deleteAgent：内置不可删、缺失报错、删除默认代理时回落 dsh', async () => {
  const dir = await tempDir();
  const store = new ConfigStore(dir);
  await store.load();
  await assert.rejects(() => store.deleteAgent('dsh'), /Built-in agent "dsh" cannot be deleted; disable it instead\./);
  await assert.rejects(() => store.deleteAgent('nope'), /Agent not found: nope/);
  await store.saveAgent({ id: 'custom', name: 'Custom', protocol: 'acp', command: 'c' });
  await store.updateSettings({ defaultAgentId: 'custom' });
  await store.deleteAgent('custom');
  assert.equal(store.getSettings().defaultAgentId, 'dsh');
  assert.equal(store.getAgent('custom'), undefined);
  await rm(dir, { recursive: true, force: true });
});

test('updateSettings：defaultWaitMs 夹取并取整，未知 defaultAgentId 报错', async () => {
  const dir = await tempDir();
  const store = new ConfigStore(dir);
  await store.load();
  assert.equal((await store.updateSettings({ defaultWaitMs: -5 })).defaultWaitMs, 0);
  assert.equal((await store.updateSettings({ defaultWaitMs: 999999 })).defaultWaitMs, 150000);
  assert.equal((await store.updateSettings({ defaultWaitMs: 100.6 })).defaultWaitMs, 101);
  await assert.rejects(() => store.updateSettings({ defaultAgentId: 'ghost' }), /Unknown defaultAgentId: ghost/);
  await rm(dir, { recursive: true, force: true });
});

test('load()：与内置预设合并（覆盖保留 builtin:true）、未知 defaultAgentId 回落 dsh、损坏 JSON 回落默认', async () => {
  const dir = await tempDir();
  const store = new ConfigStore(dir);
  await store.load();
  await writeFile(
    store.configPath,
    JSON.stringify({
      commanderEnabled: false,
      defaultAgentId: 'ghost',
      agents: [
        { id: 'dsh', name: 'DSH custom', protocol: 'acp', command: 'dsh2', args: [], enabled: false },
        { id: 'extra', name: 'Extra', protocol: 'acp', command: 'extra' },
      ],
    }),
    'utf8',
  );
  const settings = await store.load();
  assert.equal(settings.commanderEnabled, false);
  assert.equal(settings.defaultAgentId, 'dsh');
  const dsh = store.getAgent('dsh');
  assert.equal(dsh.command, 'dsh2');
  assert.equal(dsh.builtin, true);
  assert.equal(dsh.enabled, false);
  assert.equal(store.getAgent('extra').builtin, false);
  await writeFile(store.configPath, '{ corrupted', 'utf8');
  const fallback = await store.load();
  assert.deepEqual(fallback, createDefaultSettings());
  await rm(dir, { recursive: true, force: true });
});

test('atomicWriteJson 原子落盘可读回', async () => {
  const dir = await tempDir();
  const file = path.join(dir, 'a', 'b.json');
  await atomicWriteJson(file, { ok: true });
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { ok: true });
  await rm(dir, { recursive: true, force: true });
});
