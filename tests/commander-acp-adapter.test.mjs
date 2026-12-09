// @ts-check
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentApp, methods, PROTOCOL_VERSION, RequestError } from '../daemon/commander/adapters/acp-jsonrpc.mjs';
import { AcpAdapter } from '../daemon/commander/adapters/acp-adapter.mjs';
import { BUILTIN_AGENT_PRESETS } from '../daemon/commander/presets.mjs';

/** @param {unknown} actual @param {Record<string, unknown>} expected */
function matchObject(actual, expected) {
  for (const [key, value] of Object.entries(expected)) {
    assert.deepEqual(/** @type {any} */ (actual)[key], value);
  }
}

/**
 * DSH 风格 ACP mock：session/new→configOptions、prompt→权限请求→流式输出。
 */
function createMockDshLikeAgent() {
  /** @type {string[]} */
  const closedSessions = [];
  /** @type {Array<{sessionId: string, configId: string, value: unknown}>} */
  const configCalls = [];
  /** @type {Array<{sessionId: string, text: string}>} */
  const promptsReceived = [];
  /** @type {Map<string, {cwd: unknown, modelValue: string, effortValue: string, cancelled: boolean}>} */
  const sessionState = new Map();
  let counter = 0;

  /** @param {string} modelValue @param {string} effortValue */
  const buildOptions = (modelValue, effortValue) => {
    const isPro = modelValue.includes('deepseek-v4-pro');
    return [
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        currentValue: modelValue,
        options: [
          {
            group: 'deepseek-official',
            name: 'DeepSeek',
            options: [
              { value: '["deepseek-official","deepseek-flash"]', name: 'DeepSeek-V4.1-Flash' },
              { value: '["deepseek-official","deepseek-v4-pro"]', name: 'DeepSeek-V4-Pro' },
            ],
          },
        ],
      },
      {
        id: 'reasoning_effort',
        name: 'Reasoning effort',
        category: 'thought_level',
        type: 'select',
        currentValue: effortValue,
        options: isPro
          ? [
              { value: 'medium', name: 'Medium' },
              { value: 'high', name: 'High' },
            ]
          : [{ value: 'medium', name: 'Medium' }],
      },
    ];
  };

  /** @type {{client: import('../daemon/commander/adapters/acp-jsonrpc.mjs').Context} | undefined} */
  let conn;

  const app = createAgentApp({ name: 'mock-dsh-acp' })
    .onConnect((handle) => {
      conn = handle;
    })
    .onRequest(methods.agent.initialize, async () => ({
      protocolVersion: PROTOCOL_VERSION,
      agentInfo: { name: 'mock-dsh', version: '0.1.0' },
      agentCapabilities: {
        mcpCapabilities: { http: true },
        promptCapabilities: { image: false, audio: false, embeddedContext: false },
        sessionCapabilities: { close: {}, list: {}, resume: {} },
      },
      authMethods: [],
    }))
    .onRequest(methods.agent.session.new, async ({ params }) => {
      counter += 1;
      const sessionId = `ses_${counter}`;
      const modelValue = '["deepseek-official","deepseek-flash"]';
      const effortValue = 'medium';
      sessionState.set(sessionId, { cwd: params.cwd, modelValue, effortValue, cancelled: false });
      return { sessionId, configOptions: buildOptions(modelValue, effortValue) };
    })
    .onRequest(methods.agent.session.resume, async ({ params }) => {
      const state = sessionState.get(params.sessionId) ?? {
        cwd: params.cwd,
        modelValue: '["deepseek-official","deepseek-flash"]',
        effortValue: 'medium',
        cancelled: false,
      };
      sessionState.set(params.sessionId, state);
      return { configOptions: buildOptions(state.modelValue, state.effortValue) };
    })
    .onRequest(methods.agent.session.setConfigOption, async ({ params }) => {
      const state = sessionState.get(params.sessionId);
      if (!state) throw new Error('unknown session');
      const value = 'value' in params ? params.value : '';
      configCalls.push({ sessionId: params.sessionId, configId: params.configId, value });
      if (params.configId === 'model' && typeof value === 'string') {
        state.modelValue = value;
      } else if (params.configId === 'reasoning_effort' && typeof value === 'string') {
        state.effortValue = value;
      }
      return { configOptions: buildOptions(state.modelValue, state.effortValue) };
    })
    .onRequest(methods.agent.session.close, async ({ params }) => {
      closedSessions.push(params.sessionId);
      return {};
    })
    .onNotification(methods.agent.session.cancel, ({ params }) => {
      const state = sessionState.get(params.sessionId);
      if (state) state.cancelled = true;
    })
    .onRequest(methods.agent.session.prompt, async ({ params }) => {
      const state = sessionState.get(params.sessionId);
      if (!state || !conn) throw new Error('missing state');
      state.cancelled = false;
      const text = params.prompt.map((b) => (b.type === 'text' ? b.text : '')).join('');
      promptsReceived.push({ sessionId: params.sessionId, text });

      if (text.includes('WAIT_CANCEL')) {
        await new Promise((resolve) => {
          const timer = setInterval(() => {
            if (state.cancelled) {
              clearInterval(timer);
              resolve();
            }
          }, 15);
        });
        return { stopReason: 'cancelled' };
      }

      const callId = `call_${counter}`;
      await conn.client.notify(methods.client.session.update, {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: callId,
          title: 'bash',
          kind: 'other',
          status: 'in_progress',
          rawInput: { command: text.includes('DANGEROUS') ? 'git push origin main' : 'npm test' },
        },
      });

      // DSH only passes toolCallId in session/request_permission
      const perm = await conn.client.request(methods.client.session.requestPermission, {
        sessionId: params.sessionId,
        toolCall: { toolCallId: callId },
        options: [
          { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
        ],
      });

      const allowed =
        perm.outcome.outcome === 'selected' && perm.outcome.optionId === 'allow-once';

      await conn.client.notify(methods.client.session.update, {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: callId,
          status: allowed ? 'completed' : 'failed',
          content: [{ type: 'content', content: { type: 'text', text: allowed ? 'ok' : 'denied' } }],
        },
      });

      await conn.client.notify(methods.client.session.update, {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'agent_thought_chunk',
          content: { type: 'text', text: 'Checking tests...' },
        },
      });

      await conn.client.notify(methods.client.session.update, {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: {
            type: 'text',
            text: allowed ? `Done (${state.modelValue}/${state.effortValue})` : 'Permission denied',
          },
        },
      });

      await conn.client.notify(methods.client.session.update, {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'usage_update',
          used: 1200,
          size: 64000,
        },
      });

      return { stopReason: 'end_turn' };
    });

  return { app, closedSessions, configCalls, promptsReceived };
}

/**
 * Qoder legacy mock：无 configOptions、models 字段直出，set_model 兜底。
 */
function createMockLegacyQoderAgent(options = {}) {
  /** @type {Array<{sessionId: string, modelId: string}>} */
  const setModelCalls = [];
  /** @type {Array<{sessionId: string, configId: string, value: unknown}>} */
  const configOptionCalls = [];
  /** @type {string[]} */
  const closedSessions = [];

  const app = createAgentApp({ name: 'mock-qoder-legacy' })
    .onRequest(methods.agent.initialize, async () => ({
      protocolVersion: PROTOCOL_VERSION,
      agentInfo: { name: 'Qoder CLI CN', version: '1.1.86-hotfix.4' },
      agentCapabilities: {
        sessionCapabilities: { close: {}, resume: {} },
      },
      authMethods: options.requireAuth
        ? [{ id: 'qoder-login', name: 'Qoder login', description: 'Log in to Qoder' }]
        : [],
    }))
    .onRequest(methods.agent.session.new, async () => {
      if (options.requireAuth) {
        throw RequestError.authRequired();
      }
      return {
        sessionId: 'ses_legacy',
        models: {
          availableModels: [
            { modelId: 'qwen3-coder-plus', name: 'Qwen3 Coder Plus' },
            {
              modelId: 'qwen3-coder-flash',
              name: 'Qwen3 Coder Flash',
              description: 'Fast model',
            },
          ],
          currentModelId: 'qwen3-coder-plus',
        },
      };
    })
    .onRequest(methods.agent.session.setConfigOption, async ({ params }) => {
      configOptionCalls.push({
        sessionId: params.sessionId,
        configId: params.configId,
        value: 'value' in params ? params.value : undefined,
      });
      throw new Error('session/set_config_option is not supported by this mock');
    })
    .onRequest(
      'session/set_model',
      (params) => params,
      async ({ params }) => {
        setModelCalls.push(params);
        return {};
      },
    )
    .onRequest(methods.agent.session.close, async ({ params }) => {
      closedSessions.push(params.sessionId);
      return {};
    })
    .onRequest(methods.agent.session.prompt, async () => ({ stopReason: 'end_turn' }));

  return { app, setModelCalls, configOptionCalls, closedSessions };
}

/** @type {import('../daemon/commander/types.mjs').AgentConfig} */
const MOCK_CFG = {
  id: 'dsh',
  name: 'Mock DSH',
  protocol: 'acp',
  command: 'dsh',
  args: ['--profile', 'acp'],
  enabled: true,
  builtin: true,
};

/** @type {import('../daemon/commander/types.mjs').AgentConfig} */
const QODER_CFG = {
  id: 'qoder-cli',
  name: 'Qoder CLI (ACP)',
  protocol: 'acp',
  command: 'qodercli',
  args: ['--acp'],
  enabled: true,
  builtin: true,
};

test('AcpAdapter probes models and reasoning options, then closes probe session', async () => {
  const mock = createMockDshLikeAgent();
  const adapter = new AcpAdapter(MOCK_CFG, async () => ({ agentApp: mock.app }));

  const probe = await adapter.probe(path.resolve('.'));
  assert.equal(probe.installed, true);
  assert.equal(probe.connected, true);
  assert.equal(probe.models.length, 2);
  assert.equal(probe.models[1]?.value, '["deepseek-official","deepseek-v4-pro"]');
  assert.deepEqual(mock.closedSessions, ['ses_1']);

  await adapter.dispose();
});

test('AcpAdapter switches model and reasoning, joins toolCallId permission requests, and streams output', async () => {
  const mock = createMockDshLikeAgent();
  const adapter = new AcpAdapter(MOCK_CFG, async () => ({ agentApp: mock.app }));

  /** @type {string[]} */
  const seenPermNames = [];
  /** @type {unknown[]} */
  const seenInputs = [];
  const res = await adapter.runTurn(
    {
      cwd: path.resolve('.'),
      prompt: 'DANGEROUS task',
      model: 'deepseek-official/deepseek-v4-pro',
      reasoningEffort: 'high',
    },
    {
      onPermissionRequest: async (req) => {
        seenPermNames.push(req.toolName);
        seenInputs.push(req.rawInput);
        return 'allow';
      },
    },
  );

  assert.deepEqual(mock.configCalls, [
    {
      sessionId: 'ses_1',
      configId: 'model',
      value: '["deepseek-official","deepseek-v4-pro"]',
    },
    {
      sessionId: 'ses_1',
      configId: 'reasoning_effort',
      value: 'high',
    },
  ]);
  assert.deepEqual(seenPermNames, ['bash']);
  assert.deepEqual(seenInputs, [{ command: 'git push origin main' }]);
  assert.ok(res.outputText?.includes('deepseek-v4-pro'));
  assert.ok(res.outputText?.includes('high'));
  assert.deepEqual(res.usage, { used: 1200, size: 64000 });

  await adapter.dispose();
});

test('AcpAdapter supports cancellation and session resume across fresh connection', async () => {
  const mock = createMockDshLikeAgent();
  const adapter1 = new AcpAdapter(MOCK_CFG, async () => ({ agentApp: mock.app }));

  let createdId = '';
  const turnPromise = adapter1.runTurn(
    { cwd: path.resolve('.'), prompt: 'WAIT_CANCEL' },
    {
      onSessionCreated: (id) => {
        createdId = id;
      },
      onPermissionRequest: async () => 'allow',
    },
  );

  // Wait until session is created, then cancel
  await new Promise((r) => setTimeout(r, 40));
  await adapter1.cancel(createdId);
  const cancelledRes = await turnPromise;
  assert.equal(cancelledRes.stopReason, 'cancelled');
  await adapter1.dispose();

  // New adapter resumes the session id via session/resume
  const adapter2 = new AcpAdapter(MOCK_CFG, async () => ({ agentApp: mock.app }));
  const resumedRes = await adapter2.runTurn(
    { cwd: path.resolve('.'), prompt: 'follow up', sessionId: createdId },
    { onPermissionRequest: async () => 'allow' },
  );
  assert.equal(resumedRes.sessionId, createdId);
  assert.ok(resumedRes.outputText?.includes('Done'));
  await adapter2.dispose();
});

test('AcpAdapter parses legacy models and falls back to session/set_model when config options are unsupported', async () => {
  const mock = createMockLegacyQoderAgent();
  const adapter = new AcpAdapter(QODER_CFG, async () => ({ agentApp: mock.app }));

  const probe = await adapter.probe(path.resolve('.'), true);
  assert.equal(probe.installed, true);
  assert.equal(probe.connected, true);
  assert.deepEqual(probe.models, [
    { value: 'qwen3-coder-plus', name: 'Qwen3 Coder Plus' },
    {
      value: 'qwen3-coder-flash',
      name: 'Qwen3 Coder Flash',
      description: 'Fast model',
    },
  ]);
  assert.equal(probe.currentModel, 'qwen3-coder-plus');

  const result = await adapter.runTurn(
    {
      cwd: path.resolve('.'),
      prompt: 'switch model',
      model: 'qwen3-coder-flash',
    },
    { onPermissionRequest: async () => 'allow' },
  );

  assert.deepEqual(mock.configOptionCalls, [
    { sessionId: 'ses_legacy', configId: 'model', value: 'qwen3-coder-flash' },
  ]);
  assert.deepEqual(mock.setModelCalls, [
    { sessionId: 'ses_legacy', modelId: 'qwen3-coder-flash' },
  ]);
  assert.equal(result.currentModel, 'qwen3-coder-flash');
  assert.equal(result.models.length, 2);

  await adapter.dispose();
});

test('AcpAdapter returns a friendly authentication probe error while keeping the connection state', async () => {
  const mock = createMockLegacyQoderAgent({ requireAuth: true });
  const adapter = new AcpAdapter(QODER_CFG, async () => ({ agentApp: mock.app }));

  const probe = await adapter.probe(path.resolve('.'), true);
  assert.equal(probe.installed, true);
  assert.equal(probe.connected, true);
  assert.deepEqual(probe.models, []);
  assert.ok(probe.error?.includes('Authentication required'));
  assert.ok(probe.error?.includes('Qoder CLI CN 1.1.86-hotfix.4'));
  assert.ok(probe.error?.includes('qodercli login'));
  assert.ok(probe.error?.includes('QODER_PERSONAL_ACCESS_TOKEN'));

  await adapter.dispose();
});

test('BUILTIN_AGENT_PRESETS registers all newly added ACP and CLI built-in presets with verified specs', () => {
  const byId = new Map(BUILTIN_AGENT_PRESETS.map((p) => [p.id, p]));

  matchObject(byId.get('gemini-acp'), { protocol: 'acp', command: 'gemini', args: ['--acp'], enabled: true });
  matchObject(byId.get('codebuddy-acp'), { protocol: 'acp', command: 'codebuddy', args: ['--acp'], enabled: true });
  matchObject(byId.get('qwen-acp'), { protocol: 'acp', command: 'qwen', args: ['--acp'], enabled: true });
  matchObject(byId.get('kimi-acp'), { protocol: 'acp', command: 'kimi', args: ['acp'], enabled: true });
  matchObject(byId.get('cursor-acp'), {
    protocol: 'acp',
    command: 'cursor-agent',
    fallbackCommands: ['agent'],
    args: ['acp'],
    enabled: true,
  });
  matchObject(byId.get('copilot-acp'), {
    protocol: 'acp',
    command: 'copilot',
    args: ['--acp', '--stdio'],
    enabled: true,
  });
  matchObject(byId.get('claude-cli'), { protocol: 'cli', command: 'claude', enabled: true });
  matchObject(byId.get('codex-cli'), { protocol: 'cli', command: 'codex', enabled: true });
  matchObject(byId.get('gemini-cli'), { protocol: 'cli', command: 'gemini', enabled: true });
});

test('AcpAdapter falls back to session/load when ACP agent advertises loadSession without sessionCapabilities.resume', async () => {
  /** @type {string[]} */
  const loadedSessions = [];
  /** @type {{client: import('../daemon/commander/adapters/acp-jsonrpc.mjs').Context} | undefined} */
  let conn;

  const app = createAgentApp({ name: 'mock-load-only-acp' })
    .onConnect((handle) => {
      conn = handle;
    })
    .onRequest(methods.agent.initialize, async () => ({
      protocolVersion: PROTOCOL_VERSION,
      agentInfo: { name: 'mock-copilot-like', version: '1.0.0' },
      agentCapabilities: {
        loadSession: true,
      },
      authMethods: [],
    }))
    .onRequest(methods.agent.session.new, async () => ({
      sessionId: 'ses_load_1',
    }))
    .onRequest(methods.agent.session.load, async ({ params }) => {
      loadedSessions.push(params.sessionId);
      // Simulate standard ACP session/load history replay notification
      await conn?.client.notify(methods.client.session.update, {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'HISTORICAL_MESSAGE_SHOULD_NOT_LEAK' },
        },
      });
      return {};
    })
    .onRequest(methods.agent.session.prompt, async ({ params }) => {
      await conn?.client.notify(methods.client.session.update, {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Fresh reply on loaded session' },
        },
      });
      return { stopReason: 'end_turn' };
    });

  const adapter1 = new AcpAdapter(
    { id: 'copilot-acp', name: 'Copilot', protocol: 'acp', command: 'copilot', args: ['--acp', '--stdio'], enabled: true },
    async () => ({ agentApp: app }),
  );
  const turn1 = await adapter1.runTurn(
    { cwd: path.resolve('.'), prompt: 'turn 1' },
    { onPermissionRequest: async () => 'allow' },
  );
  assert.equal(turn1.sessionId, 'ses_load_1');
  await adapter1.dispose();

  const adapter2 = new AcpAdapter(
    { id: 'copilot-acp', name: 'Copilot', protocol: 'acp', command: 'copilot', args: ['--acp', '--stdio'], enabled: true },
    async () => ({ agentApp: app }),
  );
  const turn2 = await adapter2.runTurn(
    { cwd: path.resolve('.'), prompt: 'turn 2', sessionId: 'ses_load_1' },
    { onPermissionRequest: async () => 'allow' },
  );
  assert.deepEqual(loadedSessions, ['ses_load_1']);
  assert.equal(turn2.outputText, 'Fresh reply on loaded session');
  await adapter2.dispose();

  // Agent with neither resume nor loadSession must still reject with session/resume unsupported
  const noResumeApp = createAgentApp({ name: 'mock-no-resume' })
    .onRequest(methods.agent.initialize, async () => ({
      protocolVersion: PROTOCOL_VERSION,
      agentInfo: { name: 'no-resume', version: '1.0.0' },
      agentCapabilities: {},
      authMethods: [],
    }));
  const noResumeAdapter = new AcpAdapter(
    { id: 'no-resume', name: 'NoResume', protocol: 'acp', command: 'none', args: [], enabled: true },
    async () => ({ agentApp: noResumeApp }),
  );
  await assert.rejects(
    noResumeAdapter.runTurn(
      { cwd: path.resolve('.'), prompt: 'resume', sessionId: 'ses_x' },
      { onPermissionRequest: async () => 'allow' },
    ),
    /does not support session\/resume/,
  );
  await noResumeAdapter.dispose();
});
