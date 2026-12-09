// @ts-check
import { spawn } from 'node:child_process';
import { Writable, Readable } from 'node:stream';
import { createClientApp, methods, ndJsonStream, PROTOCOL_VERSION } from './acp-jsonrpc.mjs';
import { isDshAcpCommand, buildDshLlmOverlay, resolveDshTargetProfile } from '../dsh-overlay.mjs';
import { resolveSpawnSpec } from '../presets.mjs';

/** @typedef {import('./acp-jsonrpc.mjs').Context} Context */

/**
 * @typedef {Object} CachedToolCall
 * @property {string} toolCallId
 * @property {string} [title]
 * @property {string} [name]
 * @property {string} [kind]
 * @property {unknown} [rawInput]
 */

/**
 * @typedef {Object} SessionListener
 * @property {(chunk: string) => void} [onText]
 * @property {(chunk: string) => void} [onThought]
 * @property {(toolCall: import('./types.mjs').import('../types.mjs').ToolActivity) => void} [onToolCall]
 * @property {(toolCallId: string, status: string, preview?: string) => void} [onToolResult]
 * @property {(usage: {used: number, size: number}) => void} [onUsage]
 * @property {(models: import('../types.mjs').ModelOption[], currentModel?: string, reasoningOptions: import('../types.mjs').ReasoningOption[], currentReasoningEffort?: string) => void} [onConfigOptions]
 * @property {(request: import('./types.mjs').AdapterPermissionRequest, signal: AbortSignal) => Promise<'allow'|'deny'|'cancelled'>} onPermissionRequest
 */

/**
 * @typedef {Object} ParsedConfigOptions
 * @property {import('../types.mjs').ModelOption[]} models
 * @property {string} [currentModel]
 * @property {import('../types.mjs').ReasoningOption[]} reasoningOptions
 * @property {string} [currentReasoningEffort]
 */

/**
 * @typedef {Object} LegacyAcpSessionModels
 * @property {Array<{modelId: string, name?: string, description?: string}>} [availableModels]
 * @property {string} [currentModelId]
 */

/**
 * @typedef {() => Promise<{stream?: {readable: ReadableStream<unknown>, writable: WritableStream<unknown>}, agentApp?: unknown}>} AcpTransportFactory
 */

const MAX_STDERR_LINES = 80;

/**
 * 解析 ACP configOptions（含 legacy models 兜底）。
 * @param {unknown} [options]
 * @param {LegacyAcpSessionModels | undefined} [legacyModels]
 * @returns {ParsedConfigOptions}
 */
export function parseAcpConfigOptions(options, legacyModels) {
  /** @type {import('../types.mjs').ModelOption[]} */
  const models = [];
  /** @type {import('../types.mjs').ReasoningOption[]} */
  const reasoningOptions = [];
  let currentModel;
  let currentReasoningEffort;

  if (options) {
    for (const opt of options) {
      if (opt.type !== 'select') continue;

      if (opt.id === 'model' || opt.category === 'model') {
        currentModel = opt.currentValue;
        for (const item of opt.options) {
          if ('group' in item) {
            for (const entry of item.options) {
              models.push({
                value: entry.value,
                name: entry.name,
                provider: item.group,
                ...(entry.description ? { description: entry.description } : {}),
              });
            }
          } else {
            models.push({
              value: item.value,
              name: item.name,
              ...(item.description ? { description: item.description } : {}),
            });
          }
        }
      } else if (opt.id === 'reasoning_effort' || opt.category === 'thought_level') {
        currentReasoningEffort = opt.currentValue;
        for (const item of opt.options) {
          if ('group' in item) {
            for (const entry of item.options) {
              reasoningOptions.push({
                value: entry.value,
                name: entry.name,
                ...(entry.description ? { description: entry.description } : {}),
              });
            }
          } else {
            reasoningOptions.push({
              value: item.value,
              name: item.name,
              ...(item.description ? { description: item.description } : {}),
            });
          }
        }
      }
    }
  }

  if (models.length === 0 && legacyModels?.availableModels?.length) {
    for (const model of legacyModels.availableModels) {
      if (!model || typeof model.modelId !== 'string' || !model.modelId) {
        continue;
      }
      models.push({
        value: model.modelId,
        name: model.name || model.modelId,
        ...(model.description ? { description: model.description } : {}),
      });
    }
    currentModel = legacyModels.currentModelId;
  }

  return {
    models,
    currentModel,
    reasoningOptions,
    currentReasoningEffort,
  };
}

/**
 * ACP 外部 agent 的连接与状态管理层。
 */
export class AcpClientManager {
  /** @type {import('../types.mjs').AgentConfig} */
  #config;
  /** @type {AcpTransportFactory | undefined} */
  #transportFactory;
  /** @type {string | undefined} */
  #dataDir;
  /** @type {{agent: Context, closed: Promise<void>, close: (error?: unknown) => void, signal: AbortSignal} | undefined} */
  #connection;
  /** @type {import('node:child_process').ChildProcess | undefined} */
  #child;
  /** @type {unknown} */
  #initResponse;
  /** @type {Promise<Context> | undefined} */
  #connectingPromise;
  /** @type {Map<string, SessionListener>} */
  #sessionListeners = new Map();
  /** @type {Map<string, Map<string, CachedToolCall>>} */
  #toolCallsBySession = new Map();
  /** @type {Set<string>} */
  #activeSessions = new Set();
  /** @type {string[]} */
  #stderrLines = [];
  #disposed = false;
  /** @type {string | undefined} */
  #activeOverlayHash;

  /**
   * @param {import('../types.mjs').AgentConfig} config
   * @param {AcpTransportFactory} [transportFactory]
   * @param {string} [dataDir]
   */
  constructor(config, transportFactory, dataDir) {
    this.#config = config;
    this.#transportFactory = transportFactory;
    this.#dataDir = dataDir;
  }

  /** @returns {boolean} */
  isConnected() {
    return this.#connection !== undefined && !this.#disposed;
  }

  hasActiveSession(sessionId) {
    return this.#activeSessions.has(sessionId);
  }

  markSessionActive(sessionId) {
    this.#activeSessions.add(sessionId);
    if (!this.#toolCallsBySession.has(sessionId)) {
      this.#toolCallsBySession.set(sessionId, new Map());
    }
  }

  markSessionClosed(sessionId) {
    this.#activeSessions.delete(sessionId);
    this.#toolCallsBySession.delete(sessionId);
  }

  /**
   * @param {string} sessionId
   * @param {SessionListener} listener
   * @returns {() => void}
   */
  registerSessionListener(sessionId, listener) {
    this.#sessionListeners.set(sessionId, listener);
    return () => {
      if (this.#sessionListeners.get(sessionId) === listener) {
        this.#sessionListeners.delete(sessionId);
      }
    };
  }

  getStderrTail() {
    return this.#stderrLines.join('\n');
  }

  getInitializeResponse() {
    return this.#initResponse;
  }

  /**
   * DSH overlay 变化检测：变化且当前无活跃会话时重置连接。
   * @returns {Promise<boolean>} 连接是否因 overlay 变化被重置
   */
  async syncOverlayIfChanged() {
    if (this.#transportFactory || !this.#dataDir || !isDshAcpCommand(this.#config)) return false;
    const overlay = await buildDshLlmOverlay({
      dataDir: this.#dataDir,
      targetProfile: resolveDshTargetProfile(this.#config.args),
    });
    if (!this.#activeOverlayHash) {
      this.#activeOverlayHash = overlay.hash;
      return false;
    }
    if (this.#activeOverlayHash === overlay.hash) return false;
    this.#activeOverlayHash = overlay.hash;
    if (this.isConnected() && this.#activeSessions.size === 0) {
      await this.resetConnection();
      return true;
    }
    return false;
  }

  /**
   * @param {AbortSignal} [signal]
   * @returns {Promise<Context>}
   */
  async ensureConnected(signal) {
    if (this.#disposed) {
      throw new Error(`ACP client for ${this.#config.id} has been disposed.`);
    }
    if (this.#connection?.agent) return this.#connection.agent;
    if (this.#connectingPromise) return this.#connectingPromise;
    const connecting = this.openConnection(signal).finally(() => {
      if (this.#connectingPromise === connecting) this.#connectingPromise = undefined;
    });
    this.#connectingPromise = connecting;
    return connecting;
  }

  /**
   * @param {AbortSignal} [signal]
   * @returns {Promise<Context>}
   */
  async openConnection(signal) {
    this.#stderrLines.length = 0;
    const app = createClientApp({ name: `agent-commander-${this.#config.id}` })
      .onNotification(methods.client.session.update, ({ params }) => {
        this.handleSessionUpdate(params);
      })
      .onRequest(methods.client.session.requestPermission, async ({ params, signal: requestSignal }) => {
        return this.handlePermissionRequest(params, requestSignal);
      });

    /** @type {{agent: Context, closed: Promise<void>, close: (error?: unknown) => void, signal: AbortSignal}} */
    let conn;
    if (this.#transportFactory) {
      const target = await this.#transportFactory();
      if (target.agentApp) {
        conn = await app.connect(target.agentApp);
      } else if (target.stream) {
        conn = await app.connect(target.stream);
      } else {
        throw new Error('transportFactory returned neither agentApp nor stream.');
      }
    } else {
      const launchArgs = [...this.#config.args];
      if (this.#dataDir && isDshAcpCommand(this.#config)) {
        const overlay = await buildDshLlmOverlay({
          dataDir: this.#dataDir,
          targetProfile: resolveDshTargetProfile(this.#config.args),
        });
        this.#activeOverlayHash = overlay.hash;
        if (overlay.overlayPath) {
          launchArgs.push('--patch', overlay.overlayPath);
        }
      }
      const spec = await resolveSpawnSpec(
        this.#config.command,
        launchArgs,
        this.#config.fallbackCommands,
      );
      const child = spawn(spec.executable, spec.args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
        windowsHide: true,
        env: { ...process.env, ...(this.#config.env ?? {}) },
      });
      this.#child = child;
      if (child.stderr) {
        let stderrCarry = '';
        child.stderr.on('data', (chunk) => {
          stderrCarry += chunk.toString();
          const lines = stderrCarry.split(/\r?\n/);
          stderrCarry = lines.pop() ?? '';
          for (const line of lines) {
            if (!line.trim()) continue;
            this.#stderrLines.push(line);
            if (this.#stderrLines.length > MAX_STDERR_LINES) this.#stderrLines.shift();
          }
        });
      }
      child.on('exit', (code, sig) => {
        if (this.#child === child) {
          this.cleanupConnectionState(
            `External ACP process ${this.#config.id} exited (code=${String(code)}, signal=${String(sig)})`,
          );
        }
      });
      child.on('error', (err) => {
        this.#stderrLines.push(`[spawn error] ${err.message}`);
      });
      const stream = ndJsonStream(
        /** @type {WritableStream<unknown>} */ (Writable.toWeb(child.stdin)),
        /** @type {ReadableStream<Uint8Array>} */ (Readable.toWeb(child.stdout)),
      );
      conn = await app.connect(stream);
      this.#connection = conn;
    }

    this.#connection = conn;
    void conn.closed
      .catch(() => undefined)
      .then(() => {
        if (this.#connection === conn) {
          this.cleanupConnectionState(`ACP connection closed for ${this.#config.id}`);
        }
      });

    try {
      const init = await conn.agent.request(
        methods.agent.initialize,
        {
          protocolVersion: PROTOCOL_VERSION,
          clientCapabilities: {},
          clientInfo: { name: 'agent-commander', version: '0.2.0' },
        },
        signal ? { cancellationSignal: signal } : undefined,
      );
      this.#initResponse = init;
    } catch (error) {
      await this.resetConnection();
      const tail = this.getStderrTail();
      const suffix = tail ? `\n[stderr tail]\n${tail}` : '';
      throw new Error(
        `Failed to initialize ACP agent "${this.#config.id}": ${error.message}${suffix}`,
      );
    }
    return conn.agent;
  }

  /**
   * @param {unknown} params
   * @returns {void}
   */
  handleSessionUpdate(notification) {
    const sessionId = notification.sessionId;
    const update = notification.update;
    const listener = this.#sessionListeners.get(sessionId);

    let sessionTools = this.#toolCallsBySession.get(sessionId);
    if (!sessionTools) {
      sessionTools = new Map();
      this.#toolCallsBySession.set(sessionId, sessionTools);
    }

    switch (update.sessionUpdate) {
      case 'agent_message_chunk': {
        const text = extractTextFromContentBlock(update.content);
        if (text) listener?.onText?.(text);
        break;
      }
      case 'agent_thought_chunk': {
        const text = extractTextFromContentBlock(update.content);
        if (text) listener?.onThought?.(text);
        break;
      }
      case 'tool_call': {
        const toolName = update.name ?? update.title;
        sessionTools.set(update.toolCallId, {
          toolCallId: update.toolCallId,
          title: update.title,
          ...(update.name ? { name: update.name } : {}),
          ...(update.kind ? { kind: update.kind } : {}),
          ...(update.rawInput !== undefined ? { rawInput: update.rawInput } : {}),
        });
        listener?.onToolCall?.({
          callId: update.toolCallId,
          title: toolName,
          ...(update.kind ? { kind: update.kind } : {}),
          status:
            update.status === 'completed'
              ? 'completed'
              : update.status === 'failed'
                ? 'failed'
                : 'in_progress',
          ...(update.rawInput !== undefined ? { rawInput: update.rawInput } : {}),
          startedAt: Date.now(),
        });
        break;
      }
      case 'tool_call_update': {
        const cached = sessionTools.get(update.toolCallId);
        if (cached) {
          if (update.title) cached.title = update.title;
          if (update.kind) cached.kind = update.kind;
          if (update.rawInput !== undefined) cached.rawInput = update.rawInput;
        }
        const status =
          update.status === 'failed'
            ? 'failed'
            : update.status === 'completed'
              ? 'completed'
              : undefined;
        if (status) {
          listener?.onToolResult?.(
            update.toolCallId,
            status,
            extractToolResultPreview(update.content),
          );
        }
        break;
      }
      case 'usage_update': {
        listener?.onUsage?.({ used: update.used, size: update.size });
        break;
      }
      case 'config_option_update': {
        const parsed = parseAcpConfigOptions(update.configOptions);
        listener?.onConfigOptions?.(
          parsed.models,
          parsed.currentModel,
          parsed.reasoningOptions,
          parsed.currentReasoningEffort,
        );
        break;
      }
      default:
        break;
    }
  }

  /**
   * @param {unknown} params
   * @param {AbortSignal} signal
   * @returns {Promise<unknown>}
   */
  async handlePermissionRequest(params, signal) {
    const sessionTools = this.#toolCallsBySession.get(params.sessionId);
    const cached = sessionTools?.get(params.toolCall.toolCallId);
    const rawToolCall = params.toolCall;
    const toolName =
      rawToolCall.name ??
      cached?.name ??
      params.toolCall.title ??
      cached?.title ??
      params.toolCall.toolCallId;
    const rawInput =
      params.toolCall.rawInput !== undefined ? params.toolCall.rawInput : cached?.rawInput;
    const kind = params.toolCall.kind ?? cached?.kind;

    const listener = this.#sessionListeners.get(params.sessionId);
    if (!listener) {
      const rejectOpt =
        params.options.find((o) => o.kind === 'reject_once' || o.kind === 'reject_always') ??
        params.options[0];
      if (!rejectOpt) {
        return { outcome: { outcome: 'cancelled' } };
      }
      return { outcome: { outcome: 'selected', optionId: rejectOpt.optionId } };
    }

    const decision = await listener.onPermissionRequest(
      {
        sessionId: params.sessionId,
        toolCallId: params.toolCall.toolCallId,
        toolName,
        ...(kind ? { kind } : {}),
        ...(rawInput !== undefined ? { rawInput } : {}),
        options: params.options.map((o) => ({
          optionId: o.optionId,
          name: o.name,
          kind: o.kind,
        })),
      },
      signal,
    );

    if (decision === 'cancelled' || signal.aborted) {
      return { outcome: { outcome: 'cancelled' } };
    }

    if (decision === 'allow') {
      const allowOpt =
        params.options.find((o) => o.kind === 'allow_once') ??
        params.options.find((o) => o.kind === 'allow_always') ??
        params.options.find((o) => o.optionId.includes('allow'));
      if (allowOpt) {
        return { outcome: { outcome: 'selected', optionId: allowOpt.optionId } };
      }
      return { outcome: { outcome: 'cancelled' } };
    }

    const rejectOpt =
      params.options.find((o) => o.kind === 'reject_once') ??
      params.options.find((o) => o.kind === 'reject_always') ??
      params.options.find((o) => o.optionId.includes('reject'));
    if (rejectOpt) {
      return { outcome: { outcome: 'selected', optionId: rejectOpt.optionId } };
    }
    return { outcome: { outcome: 'cancelled' } };
  }

  /**
   * @param {string} reason
   * @returns {void}
   */
  cleanupConnectionState(reason) {
    void reason;
    this.#connection = undefined;
    this.#child = undefined;
  }

  /** @returns {Promise<void>} */
  async resetConnection() {
    const conn = this.#connection;
    const child = this.#child;
    this.cleanupConnectionState('reset');
    if (conn) {
      try {
        conn.close();
      } catch {
        // 已关闭或关闭失败都不影响重置流程
      }
    }
    if (child && !child.killed) {
      try {
        child.stdin.end();
        child.kill('SIGTERM');
      } catch {
        // 忽略
      }
      const exitTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          try {
            child.kill('SIGKILL');
          } catch {
            // 忽略
          }
        }
      }, 1200);
      await new Promise((resolve) => {
        child.once('exit', () => {
          clearTimeout(exitTimer);
          resolve();
        });
      });
    }
  }

  /** @returns {Promise<void>} */
  async dispose() {
    this.#disposed = true;
    await this.resetConnection();
    this.#sessionListeners.clear();
  }
}

/**
 * 从 content 块中提取文本（对齐上游 extractTextFromContentBlock）。
 * @param {unknown} content
 * @returns {string | undefined}
 */
function extractTextFromContentBlock(block) {
  if (!block || typeof block !== 'object') return '';
  const record = /** @type {any} */ (block);
  if (record.type === 'text' && typeof record.text === 'string') return record.text;
  if (record.type === 'resource_link' && typeof record.uri === 'string') {
    return `[resource_link ${String(record.name ?? '')} ${record.uri}]`;
  }
  if (record.type === 'content' && record.content) {
    return extractTextFromContentBlock(record.content);
  }
  return '';
}

/**
 * 从 tool_call_update content 中提取结果预览文本。
 * @param {unknown} content
 * @returns {string | undefined}
 */
function extractToolResultPreview(content) {
  if (!Array.isArray(content) || content.length === 0) return undefined;
  const parts = [];
  for (const item of content) {
    const text = extractTextFromContentBlock(item);
    if (text) {
      parts.push(text);
    } else if (item && typeof item === 'object' && /** @type {any} */ (item).type === 'diff') {
      parts.push(`[diff ${String(/** @type {any} */ (item).path ?? '')}]`);
    }
  }
  if (parts.length === 0) return undefined;
  const joined = parts.join('\n').trim();
  return joined.length > 600 ? `${joined.slice(0, 597)}...` : joined;
}

export { methods };
