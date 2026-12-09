// 1:1 改写自上游 tests/cli-adapter.test.ts（vitest → node:test + node:assert/strict）。
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CliAdapter } from '../daemon/commander/adapters/cli-adapter.mjs';
import {
  BUILTIN_AGENT_PRESETS,
  detectCommand,
  resolveSpawnSpec,
} from '../daemon/commander/presets.mjs';
import { ConfigStore } from '../daemon/commander/store.mjs';

/** @typedef {import('../daemon/commander/types.mjs').AgentConfig} AgentConfig */

const tempDirs = [];
const savedEnv = new Map();

async function makeTempDir() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ac-cli-test-'));
  tempDirs.push(dir);
  return dir;
}

function setEnv(key, value) {
  if (!savedEnv.has(key)) {
    savedEnv.set(key, process.env[key]);
  }
  process.env[key] = value;
}

function getPreset(id) {
  const found = BUILTIN_AGENT_PRESETS.find((p) => p.id === id);
  if (!found) {
    throw new Error(`Missing built-in preset: ${id}`);
  }
  return structuredClone(found);
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    await rm(d, { recursive: true, force: true }).catch(() => undefined);
  }
  for (const [key, value] of savedEnv) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  savedEnv.clear();
});

describe('CliAdapter', () => {
  it('executes mock ndjson CLI via stdin, parses events, and supports resume', async () => {
    const dir = await makeTempDir();
    const scriptPath = path.join(dir, 'mock-cli.mjs');
    await writeFile(
      scriptPath,
      `
import fs from 'node:fs';
const args = process.argv.slice(2);
const stdinText = fs.readFileSync(0, 'utf8').trim();
const resumeIdx = args.indexOf('--session-id');
const sessionId = resumeIdx >= 0 ? args[resumeIdx + 1] : 'ses_cli_1';
console.log(JSON.stringify({ type: 'session', sessionId }));
console.log(JSON.stringify({ type: 'tool_call', callId: 'c1', tool: 'read', arguments: { path: 'a.txt' } }));
console.log(JSON.stringify({ type: 'tool_result', callId: 'c1', output: 'ok', exitCode: 0 }));
console.log(JSON.stringify({ type: 'text', delta: 'Echo: ' + stdinText }));
console.log(JSON.stringify({ type: 'final', sessionId, text: 'Final: ' + stdinText }));
`,
      'utf8',
    );

    const cfg = /** @type {AgentConfig} */ ({
      id: 'mock-cli',
      name: 'Mock CLI',
      protocol: 'cli',
      command: process.execPath,
      args: [scriptPath],
      enabled: true,
      cliOptions: {
        promptVia: 'stdin',
        argsTemplate: ['--json'],
        resumeArgsTemplate: ['--json', '--session-id', '{{sessionId}}'],
        outputFormat: 'ndjson',
      },
    });

    const adapter = new CliAdapter(cfg);
    const toolEvents = [];
    const res1 = await adapter.runTurn(
      { cwd: dir, prompt: 'hello world' },
      {
        onToolCall: (act) => toolEvents.push(`call:${act.title}`),
        onToolResult: (id, status) => toolEvents.push(`res:${id}:${status}`),
        onPermissionRequest: async () => 'allow',
      },
    );

    assert.strictEqual(res1.sessionId, 'ses_cli_1');
    assert.strictEqual(res1.outputText, 'Final: hello world');
    assert.deepStrictEqual(toolEvents, ['call:read', 'res:c1:completed']);

    const res2 = await adapter.runTurn(
      { cwd: dir, prompt: 'round 2', sessionId: 'ses_cli_1' },
      { onPermissionRequest: async () => 'allow' },
    );
    assert.strictEqual(res2.sessionId, 'ses_cli_1');
    assert.strictEqual(res2.outputText, 'Final: round 2');
  });

  it('executes plain text CLI via argument template and handles cancellation', async () => {
    const dir = await makeTempDir();
    const scriptPath = path.join(dir, 'mock-text-cli.mjs');
    await writeFile(
      scriptPath,
      `
const args = process.argv.slice(2);
if (args.includes('SLEEP')) {
  setTimeout(() => console.log('late'), 5000);
} else {
  console.log('TEXT:' + args.join('|'));
}
`,
      'utf8',
    );

    const cfg = /** @type {AgentConfig} */ ({
      id: 'mock-text',
      name: 'Mock Text CLI',
      protocol: 'cli',
      command: process.execPath,
      args: [scriptPath],
      enabled: true,
      cliOptions: {
        promptVia: 'arg',
        argsTemplate: ['-p', '{{prompt}}', '--model', '{{model}}'],
        outputFormat: 'text',
      },
    });

    const adapter = new CliAdapter(cfg);
    const res = await adapter.runTurn(
      { cwd: dir, prompt: 'ping' },
      { onPermissionRequest: async () => 'allow' },
    );
    // Notice --model should be omitted when model is undefined!
    assert.strictEqual(res.outputText, 'TEXT:-p|ping');

    let sid = '';
    const slowPromise = adapter.runTurn(
      { cwd: dir, prompt: 'SLEEP' },
      {
        onSessionCreated: (s) => {
          sid = s;
        },
        onPermissionRequest: async () => 'allow',
      },
    );
    await new Promise((r) => setTimeout(r, 60));
    await adapter.cancel(sid);
    const cancelled = await slowPromise;
    assert.strictEqual(cancelled.stopReason, 'cancelled');
  });

  it('supports Claude Code stream-json dialect, session resume, permission flags, stream dedupe, and errors', async () => {
    const dir = await makeTempDir();
    const scriptPath = path.join(dir, 'mock-claude.mjs');
    await writeFile(
      scriptPath,
      `
import fs from 'node:fs';
const args = process.argv.slice(2);
const stdinText = fs.readFileSync(0, 'utf8').trim();

if (stdinText === 'FAIL') {
  console.log(JSON.stringify({
    type: 'result',
    subtype: 'error_during_execution',
    is_error: true,
    session_id: 'claude_err_1',
    errors: ['Permission denied by headless policy']
  }));
  process.exit(0);
}

const resumeIdx = args.indexOf('--resume');
const sid = resumeIdx >= 0 ? args[resumeIdx + 1] : 'claude_ses_1';

console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-sonnet-4-5' }));
if (stdinText === 'STREAM') {
  console.log(JSON.stringify({ type: 'stream_event', session_id: sid, event: { type: 'message_start' } }));
  console.log(JSON.stringify({ type: 'stream_event', session_id: sid, event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'Deep ' } } }));
  console.log(JSON.stringify({ type: 'stream_event', session_id: sid, event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'thought' } } }));
  console.log(JSON.stringify({ type: 'stream_event', session_id: sid, event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Part 1 ' } } }));
  console.log(JSON.stringify({ type: 'stream_event', session_id: sid, event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Part 2' } } }));
  console.log(JSON.stringify({
    type: 'assistant',
    session_id: sid,
    message: {
      content: [
        { type: 'thinking', thinking: 'Deep thought' },
        { type: 'text', text: 'Part 1 Part 2' }
      ]
    }
  }));
  console.log(JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: false,
    session_id: sid,
    result: 'Part 1 Part 2',
    usage: { input_tokens: 100, cache_read_input_tokens: 40, output_tokens: 25 },
    modelUsage: { 'claude-sonnet-4-5': { contextWindow: 200000 } }
  }));
  process.exit(0);
}

console.log(JSON.stringify({
  type: 'assistant',
  session_id: sid,
  message: {
    content: [
      { type: 'thinking', thinking: 'Inspecting workspace' },
      { type: 'tool_use', id: 'tu_1', name: 'Read', input: { file_path: 'src/index.ts' } }
    ]
  }
}));
console.log(JSON.stringify({
  type: 'user',
  session_id: sid,
  message: {
    content: [
      { type: 'tool_result', tool_use_id: 'tu_1', content: 'export const ok = true;', is_error: false }
    ]
  }
}));
console.log(JSON.stringify({
  type: 'assistant',
  session_id: sid,
  message: {
    content: [
      { type: 'text', text: 'ARGS:' + args.join('|') + ' PROMPT:' + stdinText }
    ]
  }
}));
console.log(JSON.stringify({
  type: 'result',
  subtype: 'success',
  is_error: false,
  session_id: sid,
  result: 'ARGS:' + args.join('|') + ' PROMPT:' + stdinText,
  usage: { input_tokens: 300, cache_creation_input_tokens: 20, cache_read_input_tokens: 80, output_tokens: 50 },
  modelUsage: { 'claude-sonnet-4-5': { contextWindow: 200000 } }
}));
`,
      'utf8',
    );

    const preset = getPreset('claude-cli');
    const cfg = /** @type {AgentConfig} */ ({
      ...preset,
      command: process.execPath,
      args: [scriptPath],
    });

    const adapter = new CliAdapter(cfg);
    const toolCalls = [];
    const toolResults = [];
    const usageEvents = [];

    const res1 = await adapter.runTurn(
      { cwd: dir, prompt: 'check repo', permission: 'read-only', model: 'claude-sonnet-4-5' },
      {
        onToolCall: (t) => toolCalls.push(t),
        onToolResult: (id, status, preview) => toolResults.push({ id, status, preview }),
        onUsage: (u) => usageEvents.push(u),
        onPermissionRequest: async () => 'allow',
      },
    );

    assert.strictEqual(res1.sessionId, 'claude_ses_1');
    assert.strictEqual(res1.thoughtSummary, 'Inspecting workspace');
    assert.ok(res1.outputText.includes('--output-format|stream-json|--verbose|--model|claude-sonnet-4-5|--permission-mode|plan'));
    assert.ok(res1.outputText.includes('PROMPT:check repo'));
    assert.strictEqual(toolCalls.length, 1);
    assert.strictEqual(toolCalls[0].title, 'Read');
    assert.deepStrictEqual(toolResults, [
      { id: 'tu_1', status: 'completed', preview: 'export const ok = true;' },
    ]);
    assert.deepStrictEqual(res1.usage, {
      used: 450,
      size: 200000,
      inputTokens: 320,
      outputTokens: 50,
      cachedInputTokens: 80,
    });
    assert.deepStrictEqual(usageEvents.at(-1), res1.usage);

    // Resume + workspace-exec permission mapping
    const res2 = await adapter.runTurn(
      { cwd: dir, prompt: 'run tests', sessionId: 'claude_ses_1', permission: 'workspace-exec' },
      { onPermissionRequest: async () => 'allow' },
    );
    assert.strictEqual(res2.sessionId, 'claude_ses_1');
    assert.ok(res2.outputText.includes('--resume|claude_ses_1'));
    assert.ok(res2.outputText.includes('--permission-mode|acceptEdits|--allowedTools|Bash'));

    // full-access permission mapping + stream_event dedupe
    const streamedChunks = [];
    const streamedThoughts = [];
    const resStream = await adapter.runTurn(
      { cwd: dir, prompt: 'STREAM', permission: 'full-access' },
      {
        onText: (c) => streamedChunks.push(c),
        onThought: (c) => streamedThoughts.push(c),
        onPermissionRequest: async () => 'allow',
      },
    );
    assert.strictEqual(streamedChunks.join(''), 'Part 1 Part 2');
    assert.strictEqual(streamedThoughts.join(''), 'Deep thought');
    assert.strictEqual(resStream.outputText, 'Part 1 Part 2');
    assert.strictEqual(resStream.thoughtSummary, 'Deep thought');

    // Error result handling
    await assert.rejects(
      adapter.runTurn(
        { cwd: dir, prompt: 'FAIL', permission: 'workspace-write' },
        { onPermissionRequest: async () => 'allow' },
      ),
      /Permission denied by headless policy/,
    );
  });

  it('supports OpenAI Codex exec --json, exec resume, flag placement before exec, reasoning, tools, and usage', async () => {
    const dir = await makeTempDir();
    const scriptPath = path.join(dir, 'mock-codex.mjs');
    await writeFile(
      scriptPath,
      `
import fs from 'node:fs';
const args = process.argv.slice(2);
const stdinText = fs.readFileSync(0, 'utf8').trim();

if (stdinText === 'FAIL') {
  console.log(JSON.stringify({ type: 'thread.started', thread_id: 'thr_fail' }));
  console.log(JSON.stringify({ type: 'turn.failed', error: { message: 'Sandbox rejected command' } }));
  process.exit(0);
}

const isResume = args.includes('resume');
const execIdx = args.indexOf('exec');
const approvalIdx = args.indexOf('--ask-for-approval');
const sandboxIdx = args.indexOf('--sandbox');
if (approvalIdx < 0 || sandboxIdx < 0 || approvalIdx > execIdx || sandboxIdx > execIdx) {
  console.error('Invalid flag ordering: global flags must precede exec');
  process.exit(2);
}

const threadId = isResume ? args[args.indexOf('resume') + 4] || 'thr_unknown' : 'thr_codex_1';
const resumeSid = isResume ? args[args.length - 2] : undefined;
const effectiveTid = resumeSid && resumeSid !== '-' ? resumeSid : threadId;

console.log(JSON.stringify({ type: 'thread.started', thread_id: effectiveTid }));
console.log(JSON.stringify({
  type: 'item.completed',
  item: { id: 'it_reason', type: 'reasoning', text: 'Planning patch' }
}));
console.log(JSON.stringify({
  type: 'item.started',
  item: { id: 'it_cmd', type: 'command_execution', command: 'npm test', status: 'in_progress' }
}));
console.log(JSON.stringify({
  type: 'item.completed',
  item: { id: 'it_cmd', type: 'command_execution', command: 'npm test', exit_code: 0, aggregated_output: '65 passed', status: 'completed' }
}));
console.log(JSON.stringify({
  type: 'item.completed',
  item: { id: 'it_file', type: 'file_change', status: 'completed', changes: [{ path: 'src/a.ts', kind: 'modify' }] }
}));
console.log(JSON.stringify({
  type: 'item.completed',
  item: { id: 'it_msg', type: 'agent_message', text: 'CODEX:' + args.join('|') + ' STDIN:' + stdinText }
}));
console.log(JSON.stringify({
  type: 'turn.completed',
  usage: { input_tokens: 1200, cached_input_tokens: 300, output_tokens: 80 }
}));
`,
      'utf8',
    );

    const preset = getPreset('codex-cli');
    const cfg = /** @type {AgentConfig} */ ({
      ...preset,
      command: process.execPath,
      args: [scriptPath],
    });

    const adapter = new CliAdapter(cfg);
    const toolCalls = [];
    const toolResults = [];

    const res1 = await adapter.runTurn(
      {
        cwd: dir,
        prompt: 'implement fix',
        permission: 'workspace-write',
        reasoningEffort: 'high',
      },
      {
        onToolCall: (t) => toolCalls.push(t),
        onToolResult: (id, status, preview) => toolResults.push({ id, status, preview }),
        onPermissionRequest: async () => 'allow',
      },
    );

    assert.strictEqual(res1.sessionId, 'thr_codex_1');
    assert.strictEqual(res1.thoughtSummary, 'Planning patch');
    assert.ok(res1.outputText.includes('--ask-for-approval|never|--sandbox|workspace-write|exec|--json'));
    assert.ok(res1.outputText.includes('-c|model_reasoning_effort=high|-'));
    assert.ok(res1.outputText.includes('STDIN:implement fix'));
    assert.deepStrictEqual(toolCalls.map((t) => t.title), ['bash', 'file_change']);
    assert.deepStrictEqual(toolResults, [
      { id: 'it_cmd', status: 'completed', preview: '65 passed' },
      { id: 'it_file', status: 'completed', preview: 'modify:src/a.ts' },
    ]);
    assert.deepStrictEqual(res1.usage, {
      used: 1280,
      size: 0,
      inputTokens: 1200,
      outputTokens: 80,
      cachedInputTokens: 300,
    });

    // Resume + read-only + no reasoningEffort (must drop `-c` pair cleanly)
    const res2 = await adapter.runTurn(
      {
        cwd: dir,
        prompt: 'verify only',
        sessionId: 'thr_codex_1',
        permission: 'read-only',
      },
      { onPermissionRequest: async () => 'allow' },
    );
    assert.strictEqual(res2.sessionId, 'thr_codex_1');
    assert.ok(res2.outputText.includes('--ask-for-approval|never|--sandbox|read-only|exec|resume|--json'));
    assert.ok(res2.outputText.includes('thr_codex_1|-'));
    assert.ok(!res2.outputText.includes('model_reasoning_effort'));

    // full-access permission tier
    const res3 = await adapter.runTurn(
      { cwd: dir, prompt: 'full', permission: 'full-access' },
      { onPermissionRequest: async () => 'allow' },
    );
    assert.ok(res3.outputText.includes('--sandbox|danger-full-access|exec'));

    await assert.rejects(
      adapter.runTurn(
        { cwd: dir, prompt: 'FAIL', permission: 'workspace-write' },
        { onPermissionRequest: async () => 'allow' },
      ),
      /Sandbox rejected command/,
    );
  });

  it('supports upgraded Gemini CLI stream-json dialect, resume, warnings, stats, and approval-mode', async () => {
    const dir = await makeTempDir();
    const scriptPath = path.join(dir, 'mock-gemini.mjs');
    await writeFile(
      scriptPath,
      `
const args = process.argv.slice(2);
const pIdx = args.indexOf('-p');
const prompt = pIdx >= 0 ? args[pIdx + 1] : '';
const resumeIdx = args.indexOf('--resume');
const sid = resumeIdx >= 0 ? args[resumeIdx + 1] : 'gem_ses_1';

if (prompt === 'FAIL') {
  console.log(JSON.stringify({ type: 'init', session_id: sid, model: 'gemini-2.5-pro' }));
  console.log(JSON.stringify({ type: 'error', severity: 'error', message: 'Quota exceeded' }));
  process.exit(1);
}

console.log(JSON.stringify({ type: 'init', session_id: sid, model: 'gemini-2.5-pro' }));
console.log(JSON.stringify({ type: 'message', role: 'user', content: prompt }));
console.log(JSON.stringify({ type: 'tool_use', tool_id: 'gt_1', tool_name: 'read_file', parameters: { path: 'README.md' } }));
console.log(JSON.stringify({ type: 'tool_result', tool_id: 'gt_1', status: 'success', output: 'ok' }));
console.log(JSON.stringify({ type: 'error', severity: 'warning', message: 'Non-fatal notice' }));
console.log(JSON.stringify({ type: 'message', role: 'assistant', content: 'GEM:', delta: true }));
console.log(JSON.stringify({ type: 'message', role: 'assistant', content: args.join('|'), delta: true }));
console.log(JSON.stringify({
  type: 'result',
  status: 'success',
  stats: { total_tokens: 620, input_tokens: 500, output_tokens: 120, cached: 50 }
}));
`,
      'utf8',
    );

    const preset = getPreset('gemini-cli');
    const cfg = /** @type {AgentConfig} */ ({
      ...preset,
      command: process.execPath,
      args: [scriptPath],
    });

    const adapter = new CliAdapter(cfg);
    const toolCalls = [];
    const res1 = await adapter.runTurn(
      { cwd: dir, prompt: 'analyze', permission: 'read-only', model: 'gemini-2.5-pro' },
      {
        onToolCall: (t) => toolCalls.push(t),
        onPermissionRequest: async () => 'allow',
      },
    );

    assert.strictEqual(res1.sessionId, 'gem_ses_1');
    assert.strictEqual(res1.outputText.startsWith('GEM:'), true);
    assert.ok(!res1.outputText.includes('analyzeGEM:'));
    assert.ok(res1.outputText.includes('--approval-mode|plan'));
    assert.strictEqual(toolCalls.length, 1);
    assert.strictEqual(toolCalls[0].title, 'read_file');
    assert.deepStrictEqual(res1.usage, {
      used: 620,
      size: 0,
      inputTokens: 500,
      outputTokens: 120,
      cachedInputTokens: 50,
    });

    const res2 = await adapter.runTurn(
      { cwd: dir, prompt: 'apply edit', sessionId: 'gem_ses_1', permission: 'full-access' },
      { onPermissionRequest: async () => 'allow' },
    );
    assert.ok(res2.outputText.includes('--resume|gem_ses_1|-p|apply edit|--output-format|stream-json|--approval-mode|yolo'));

    await assert.rejects(
      adapter.runTurn(
        { cwd: dir, prompt: 'FAIL', permission: 'workspace-write' },
        { onPermissionRequest: async () => 'allow' },
      ),
      /Quota exceeded/,
    );
  });

  it('resolves generic fallbackCommands aliases on PATH and executes via shim', async () => {
    const dir = await makeTempDir();
    const binDir = path.join(dir, 'bin');
    await mkdir(binDir, { recursive: true });

    const targetJs = path.join(binDir, 'mock-cursor-alias.mjs');
    await writeFile(
      targetJs,
      `console.log('ALIAS:' + process.argv.slice(2).join('|'));\n`,
      'utf8',
    );

    if (process.platform === 'win32') {
      const cmdPath = path.join(binDir, 'agent.CMD');
      await writeFile(cmdPath, `@echo off\r\n"%_prog%" "%dp0%\\mock-cursor-alias.mjs" %*\r\n`, 'utf8');
      setEnv('PATHEXT', '.CMD;.EXE;.BAT;.COM');
    } else {
      const shPath = path.join(binDir, 'agent');
      await writeFile(shPath, `#!/usr/bin/env node\nimport './mock-cursor-alias.mjs';\n`, 'utf8');
      await chmod(shPath, 0o755);
    }

    setEnv('PATH', binDir);

    const detection = await detectCommand('cursor-agent', ['agent']);
    assert.strictEqual(detection.installed, true);
    assert.ok(detection.resolvedExecutable);

    const spec = await resolveSpawnSpec('cursor-agent', ['acp'], ['agent']);
    assert.ok(spec.args.includes('acp'));

    const adapter = new CliAdapter({
      id: 'cursor-cli-test',
      name: 'Cursor CLI Test',
      protocol: 'cli',
      command: 'cursor-agent',
      fallbackCommands: ['agent'],
      args: [],
      enabled: true,
      cliOptions: {
        promptVia: 'arg',
        argsTemplate: ['-p', '{{prompt}}'],
        outputFormat: 'text',
      },
    });
    const probe = await adapter.probe();
    assert.strictEqual(probe.installed, true);

    const res = await adapter.runTurn(
      { cwd: dir, prompt: 'hello' },
      { onPermissionRequest: async () => 'allow' },
    );
    assert.strictEqual(res.outputText, 'ALIAS:-p|hello');
  });

  it('smoothly upgrades legacy stock v0.1.0 gemini-cli in ConfigStore while preserving customized configs', async () => {
    const dataDir1 = await makeTempDir();
    await writeFile(
      path.join(dataDir1, 'config.json'),
      JSON.stringify({
        commanderEnabled: true,
        defaultPermission: 'workspace-write',
        defaultAgentId: 'dsh',
        autoWorktree: true,
        defaultWaitMs: 120000,
        agents: [
          {
            id: 'gemini-cli',
            name: 'Gemini CLI',
            description: 'Google Gemini CLI non-interactive mode fallback.',
            protocol: 'cli',
            command: 'gemini',
            args: [],
            enabled: false,
            builtin: true,
            cliOptions: {
              promptVia: 'arg',
              argsTemplate: ['-p', '{{prompt}}'],
              outputFormat: 'text',
            },
          },
        ],
      }),
      'utf8',
    );

    const store1 = new ConfigStore(dataDir1);
    const loaded1 = await store1.load();
    assert.strictEqual(loaded1.agents.length, BUILTIN_AGENT_PRESETS.length);
    const upgradedGemini = loaded1.agents.find((a) => a.id === 'gemini-cli');
    assert.strictEqual(upgradedGemini?.enabled, false);
    assert.strictEqual(upgradedGemini?.cliOptions?.outputFormat, 'ndjson');
    assert.strictEqual(upgradedGemini?.cliOptions?.ndjsonDialect, 'gemini');
    assert.ok(upgradedGemini?.cliOptions?.resumeArgsTemplate.includes('--resume'));
    assert.deepStrictEqual(upgradedGemini?.cliOptions?.permissionArgs?.['read-only'], ['--approval-mode', 'plan']);

    // Custom user-edited gemini-cli must NOT be overwritten
    const dataDir2 = await makeTempDir();
    await writeFile(
      path.join(dataDir2, 'config.json'),
      JSON.stringify({
        agents: [
          {
            id: 'gemini-cli',
            name: 'My Custom Gemini',
            protocol: 'cli',
            command: 'gemini',
            args: [],
            enabled: true,
            cliOptions: {
              promptVia: 'arg',
              argsTemplate: ['-p', '{{prompt}}', '--yolo'],
              outputFormat: 'text',
            },
          },
        ],
      }),
      'utf8',
    );

    const store2 = new ConfigStore(dataDir2);
    const loaded2 = await store2.load();
    const customGemini = loaded2.agents.find((a) => a.id === 'gemini-cli');
    assert.strictEqual(customGemini?.name, 'My Custom Gemini');
    assert.strictEqual(customGemini?.cliOptions?.outputFormat, 'text');
    assert.deepStrictEqual(customGemini?.cliOptions?.argsTemplate, ['-p', '{{prompt}}', '--yolo']);
  });
});
