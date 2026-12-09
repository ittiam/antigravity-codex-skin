// @ts-check
import os from 'node:os';
import path from 'node:path';
import { methods } from './acp-jsonrpc.mjs';
import { detectCommand } from '../presets.mjs';
import { AcpClientManager, parseAcpConfigOptions } from './acp-client.mjs';

/**
 * @typedef {import('./acp-client.mjs').ParsedConfigOptions} ParsedConfigOptions
 * @typedef {import('./acp-client.mjs').LegacyAcpSessionModels} LegacyAcpSessionModels
 * @typedef {import('./acp-client.mjs').AcpTransportFactory} AcpTransportFactory
 * @typedef {import('./types.mjs').AdapterProbeResult} AdapterProbeResult
 * @typedef {import('./types.mjs').AdapterTurnCallbacks} AdapterTurnCallbacks
 * @typedef {import('./types.mjs').AdapterTurnRequest} AdapterTurnRequest
 * @typedef {import('./types.mjs').AdapterTurnResult} AdapterTurnResult
 * @typedef {import('./types.mjs').ExternalAgentAdapter} ExternalAgentAdapter
 * @typedef {import('./acp-jsonrpc.mjs').Context} ClientContext
 */

const PROBE_CACHE_TTL_MS = 60_000;

/**
 * @param {import('../types.mjs').ModelOption[]} models
 * @param {string} requested
 * @returns {string | undefined}
 */
function matchModelChoice(models, requested) {
  const needle = requested.trim();
  if (!needle) return undefined;

  // 1. Exact value match (including opaque JSON strings like '["deepseek-official","deepseek-flash"]')
  const exactValue = models.find((m) => m.value === needle);
  if (exactValue) return exactValue.value;

  // 2. Match JSON-encoded [provider, model] emitted by DSH
  for (const m of models) {
    if (m.value.startsWith('[')) {
      try {
        const decoded = JSON.parse(m.value);
        if (Array.isArray(decoded) && decoded.length >= 2) {
          const provider = String(decoded[0]);
          const modelId = String(decoded[1]);
          if (
            `${provider}/${modelId}` === needle ||
            `${provider}::${modelId}` === needle ||
            modelId === needle
          ) {
            return m.value;
          }
        }
      } catch {
        // ignore non-JSON opaque value
      }
    }
  }

  // 3. Exact or case-insensitive name match
  const lower = needle.toLowerCase();
  const byName =
    models.find((m) => m.name === needle) ??
    models.find((m) => m.name.toLowerCase() === lower) ??
    models.find((m) => m.value.toLowerCase() === lower);
  return byName?.value;
}

/**
 * @param {import('../types.mjs').ReasoningOption[]} options
 * @param {string} requested
 * @returns {string | undefined}
 */
function matchReasoningChoice(options, requested) {
  const needle = requested.trim();
  const exact = options.find((o) => o.value === needle);
  if (exact) return exact.value;
  const lower = needle.toLowerCase();
  return options.find((o) => o.name.toLowerCase() === lower || o.value.toLowerCase() === lower)?.value;
}

/**
 * @param {unknown} options
 * @returns {boolean}
 */
function hasModelConfigOption(options) {
  return Boolean(options?.some((option) => option.id === 'model'));
}

/**
 * @param {unknown} configOptions
 * @param {LegacyAcpSessionModels | undefined} legacyModels
 * @returns {boolean}
 */
function shouldUseLegacyModelFallback(configOptions, legacyModels) {
  return !hasModelConfigOption(configOptions) && Boolean(legacyModels?.availableModels?.length);
}

/**
 * @param {ClientContext} agent
 * @param {string} sessionId
 * @param {string} modelId
 * @returns {Promise<void>}
 */
async function requestLegacySetModel(agent, sessionId, modelId) {
  const sessionMethods = methods.agent.session;
  const method =
    typeof sessionMethods.setModel === 'string' ? sessionMethods.setModel : 'session/set_model';
  await agent.request(method, { sessionId, modelId });
}

/**
 * @param {ClientContext} agent
 * @param {string} sessionId
 * @param {string} matchedModel
 * @param {ParsedConfigOptions} parsed
 * @param {unknown} configOptions
 * @param {LegacyAcpSessionModels | undefined} legacyModels
 * @returns {Promise<ParsedConfigOptions>}
 */
async function applySessionModelChoice(agent, sessionId, matchedModel, parsed, configOptions, legacyModels) {
  try {
    const updated = await agent.request(methods.agent.session.setConfigOption, {
      sessionId,
      configId: 'model',
      value: matchedModel,
    });
    const next = parseAcpConfigOptions(updated.configOptions, legacyModels);
    if (!updated.configOptions?.length && next.models.length > 0) {
      next.currentModel = matchedModel;
    }
    return next;
  } catch (error) {
    if (!shouldUseLegacyModelFallback(configOptions, legacyModels)) {
      throw error;
    }
    await requestLegacySetModel(agent, sessionId, matchedModel);
    return { ...parsed, currentModel: matchedModel };
  }
}

/**
 * @param {unknown} error
 * @returns {boolean}
 */
function isAuthenticationError(error) {
  const record =
    error && typeof error === 'object'
      ? /** @type {{message?: unknown, code?: unknown}} */ (error)
      : undefined;
  const message =
    error instanceof Error
      ? error.message
      : typeof record?.message === 'string'
        ? record.message
        : String(error);
  return (
    /authentication required|auth(?:entication)?[_ ]required|not authenticated|未登录|鉴权/i.test(
      message,
    ) || record?.code === -32000
  );
}

export class AcpAdapter {
  /** @type {import('../types.mjs').AgentConfig} */
  config;
  /** @type {AcpClientManager} */
  #client;
  /** @type {AdapterProbeResult | undefined} */
  #cachedProbe;
  /** @type {string | undefined} */
  #lastProbedPreferredModel;
  /** @type {AcpTransportFactory | undefined} */
  #transportFactory;

  /**
   * @param {import('../types.mjs').AgentConfig} config
   * @param {AcpTransportFactory} [transportFactory]
   * @param {string} [dataDir]
   */
  constructor(config, transportFactory, dataDir) {
    this.config = config;
    this.#transportFactory = transportFactory;
    this.#client = new AcpClientManager(config, transportFactory, dataDir);
  }

  /** @returns {boolean} */
  isConnected() {
    return this.#client.isConnected();
  }

  /**
   * @param {string} [cwd]
   * @param {boolean} [force]
   * @param {string} [preferredModel]
   * @returns {Promise<AdapterProbeResult>}
   */
  async probe(cwd, force = false, preferredModel) {
    const now = Date.now();
    const cachedProbe = this.#cachedProbe;
    const cacheValid =
      !force &&
      cachedProbe &&
      now - cachedProbe.probedAt < PROBE_CACHE_TTL_MS &&
      preferredModel === this.#lastProbedPreferredModel;

    if (cacheValid && cachedProbe) {
      return {
        ...cachedProbe,
        connected: this.isConnected(),
      };
    }

    const overlayReset = await this.#client.syncOverlayIfChanged().catch(() => false);
    if (overlayReset) {
      this.#cachedProbe = undefined;
    }

    let installed = Boolean(this.#transportFactory);
    let resolvedExecutable;

    if (!this.#transportFactory) {
      const detection = await detectCommand(this.config.command, this.config.fallbackCommands);
      installed = detection.installed;
      resolvedExecutable = detection.resolvedExecutable;
    }

    if (!installed) {
      this.#cachedProbe = {
        installed: false,
        connected: false,
        models: [],
        reasoningOptions: [],
        probedAt: now,
      };
      return this.#cachedProbe;
    }

    if (!this.config.enabled) {
      this.#cachedProbe = {
        installed: true,
        resolvedExecutable,
        connected: false,
        models: this.#cachedProbe?.models ?? [],
        reasoningOptions: this.#cachedProbe?.reasoningOptions ?? [],
        probedAt: now,
      };
      return this.#cachedProbe;
    }

    try {
      const agent = await this.#client.ensureConnected();
      const probeCwd = path.resolve(cwd ?? os.tmpdir());
      const created = await agent.request(methods.agent.session.new, {
        cwd: probeCwd,
        mcpServers: [],
      });
      const legacyModels = created.models ?? undefined;
      let parsed = parseAcpConfigOptions(created.configOptions, legacyModels);

      if (preferredModel && parsed.models.length > 0) {
        const matched = matchModelChoice(parsed.models, preferredModel);
        if (matched && matched !== parsed.currentModel) {
          try {
            parsed = await applySessionModelChoice(
              agent,
              created.sessionId,
              matched,
              parsed,
              created.configOptions,
              legacyModels,
            );
          } catch {
            // Keep baseline options if setting preferredModel fails
          }
        }
      }

      await agent
        .request(methods.agent.session.close, { sessionId: created.sessionId })
        .catch(() => undefined);

      this.#lastProbedPreferredModel = preferredModel;
      this.#cachedProbe = {
        installed: true,
        resolvedExecutable,
        connected: true,
        models: parsed.models,
        currentModel: parsed.currentModel,
        reasoningOptions: parsed.reasoningOptions,
        currentReasoningEffort: parsed.currentReasoningEffort,
        probedAt: Date.now(),
      };
      return this.#cachedProbe;
    } catch (error) {
      const authProbeError = this.formatAuthProbeError(error);
      this.#cachedProbe = {
        installed: true,
        resolvedExecutable,
        connected: authProbeError ? true : this.isConnected(),
        models: [],
        reasoningOptions: [],
        error: authProbeError ?? (error instanceof Error ? error.message : String(error)),
        probedAt: Date.now(),
      };
      return this.#cachedProbe;
    }
  }

  /**
   * @param {unknown} error
   * @returns {string | undefined}
   */
  formatAuthProbeError(error) {
    const init = this.#client.getInitializeResponse();
    if (!init?.authMethods?.length || !isAuthenticationError(error)) {
      return undefined;
    }

    const agentName = init.agentInfo?.name ?? this.config.name;
    const agentVersion = init.agentInfo?.version;
    const agentLabel = agentVersion ? `${agentName} ${agentVersion}` : agentName;
    const isQoder = /qoder/i.test(`${agentName} ${this.config.id} ${this.config.command}`);
    const loginHint = isQoder
      ? '请运行登录命令（如 qodercli login / qoderclicn login）或设置 QODER_PERSONAL_ACCESS_TOKEN 后刷新探测。'
      : '请先完成该 Agent 的登录/授权后刷新探测。';
    return `${isQoder ? 'Qoder ACP' : 'ACP'} 已连接 (${agentLabel})，但尚未完成登录鉴权 (Authentication required)。${loginHint}`;
  }

  /**
   * @param {AdapterTurnRequest} request
   * @param {AdapterTurnCallbacks} callbacks
   * @returns {Promise<AdapterTurnResult>}
   */
  async runTurn(request, callbacks) {
    const absCwd = path.resolve(request.cwd);
    const agent = await this.#client.ensureConnected();

    let sessionId = request.sessionId;
    /** @type {ParsedConfigOptions} */
    let parsedConfig = { models: [], reasoningOptions: [] };
    let sessionConfigOptions;
    let legacyModels;

    if (!sessionId) {
      const created = await agent.request(methods.agent.session.new, {
        cwd: absCwd,
        mcpServers: [],
      });
      sessionId = created.sessionId;
      this.#client.markSessionActive(sessionId);
      sessionConfigOptions = created.configOptions;
      legacyModels = created.models ?? undefined;
      parsedConfig = parseAcpConfigOptions(sessionConfigOptions, legacyModels);
    } else if (!this.#client.hasActiveSession(sessionId)) {
      const caps = this.#client.getInitializeResponse()?.agentCapabilities;
      if (caps?.sessionCapabilities?.resume) {
        const resumed = await agent.request(methods.agent.session.resume, {
          sessionId,
          cwd: absCwd,
          mcpServers: [],
        });
        this.#client.markSessionActive(sessionId);
        sessionConfigOptions = resumed.configOptions;
        legacyModels = resumed.models ?? undefined;
        parsedConfig = parseAcpConfigOptions(sessionConfigOptions, legacyModels);
      } else if (caps?.loadSession) {
        const loaded = await agent.request(methods.agent.session.load, {
          sessionId,
          cwd: absCwd,
          mcpServers: [],
        });
        this.#client.markSessionActive(sessionId);
        sessionConfigOptions = loaded?.configOptions;
        legacyModels = loaded?.models ?? undefined;
        parsedConfig = parseAcpConfigOptions(sessionConfigOptions, legacyModels);
      } else {
        throw new Error(`ACP agent "${this.config.id}" does not support session/resume for ${sessionId}`);
      }
    } else if (this.#cachedProbe) {
      parsedConfig = {
        models: this.#cachedProbe.models,
        currentModel: this.#cachedProbe.currentModel,
        reasoningOptions: this.#cachedProbe.reasoningOptions,
        currentReasoningEffort: this.#cachedProbe.currentReasoningEffort,
      };
    }

    callbacks.onSessionCreated?.(sessionId);

    // Apply model override if requested and different
    if (request.model && parsedConfig.models.length > 0) {
      const matchedModel = matchModelChoice(parsedConfig.models, request.model);
      if (!matchedModel) {
        throw new Error(
          `Requested model "${request.model}" not found in ${this.config.id} catalog.`,
        );
      }
      if (matchedModel !== parsedConfig.currentModel) {
        parsedConfig = await applySessionModelChoice(
          agent,
          sessionId,
          matchedModel,
          parsedConfig,
          sessionConfigOptions,
          legacyModels,
        );
      }
    }

    // Apply reasoning effort override if requested and supported by current model
    if (request.reasoningEffort !== undefined && request.reasoningEffort !== '') {
      if (parsedConfig.reasoningOptions.length > 0) {
        const matchedEffort = matchReasoningChoice(
          parsedConfig.reasoningOptions,
          request.reasoningEffort,
        );
        if (!matchedEffort) {
          throw new Error(
            `Requested reasoningEffort "${request.reasoningEffort}" is not supported by the selected model.`,
          );
        }
        if (matchedEffort !== parsedConfig.currentReasoningEffort) {
          const updated = await agent.request(methods.agent.session.setConfigOption, {
            sessionId,
            configId: 'reasoning_effort',
            value: matchedEffort,
          });
          parsedConfig = parseAcpConfigOptions(updated.configOptions, legacyModels);
        }
      }
    }

    callbacks.onConfigOptions?.(
      parsedConfig.models,
      parsedConfig.currentModel,
      parsedConfig.reasoningOptions,
      parsedConfig.currentReasoningEffort,
    );

    let outputText = '';
    let thoughtSummary = '';
    /** @type {import('../types.mjs').UsageInfo | undefined} */
    let latestUsage;

    const unregister = this.#client.registerSessionListener(sessionId, {
      onText: (chunk) => {
        outputText += chunk;
        callbacks.onText?.(chunk);
      },
      onThought: (chunk) => {
        thoughtSummary += chunk;
        callbacks.onThought?.(chunk);
      },
      onToolCall: (activity) => {
        callbacks.onToolCall?.(activity);
      },
      onToolResult: (callId, status, preview) => {
        callbacks.onToolResult?.(callId, status, preview);
      },
      onUsage: (usage) => {
        latestUsage = usage;
        callbacks.onUsage?.(usage);
      },
      onConfigOptions: (models, currentModel, reasoningOptions, currentReasoningEffort) => {
        parsedConfig = {
          models,
          currentModel,
          reasoningOptions: reasoningOptions ?? [],
          currentReasoningEffort,
        };
        callbacks.onConfigOptions?.(models, currentModel, reasoningOptions, currentReasoningEffort);
      },
      onPermissionRequest: callbacks.onPermissionRequest,
    });

    try {
      const promptRes = await agent.request(methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: 'text', text: request.prompt }],
      });

      if (this.#cachedProbe && parsedConfig.models.length > 0) {
        this.#cachedProbe = {
          ...this.#cachedProbe,
          models: parsedConfig.models,
          currentModel: parsedConfig.currentModel,
          reasoningOptions: parsedConfig.reasoningOptions,
          currentReasoningEffort: parsedConfig.currentReasoningEffort,
          probedAt: Date.now(),
        };
      }

      return {
        sessionId,
        stopReason: promptRes.stopReason,
        outputText: outputText.trim(),
        ...(thoughtSummary.trim() ? { thoughtSummary: thoughtSummary.trim() } : {}),
        ...(latestUsage ? { usage: latestUsage } : {}),
        models: parsedConfig.models,
        currentModel: parsedConfig.currentModel,
        reasoningOptions: parsedConfig.reasoningOptions,
        currentReasoningEffort: parsedConfig.currentReasoningEffort,
      };
    } finally {
      unregister();
    }
  }

  /**
   * @param {string} sessionId
   * @returns {Promise<void>}
   */
  async cancel(sessionId) {
    if (!this.#client.isConnected()) return;
    const agent = await this.#client.ensureConnected();
    await agent.notify(methods.agent.session.cancel, { sessionId });
  }

  /**
   * @param {string} sessionId
   * @returns {Promise<void>}
   */
  async closeSession(sessionId) {
    if (!this.#client.hasActiveSession(sessionId)) return;
    try {
      const agent = await this.#client.ensureConnected();
      await agent.request(methods.agent.session.close, { sessionId });
    } finally {
      this.#client.markSessionClosed(sessionId);
    }
  }

  /** @returns {Promise<void>} */
  async dispose() {
    await this.#client.dispose();
  }
}
