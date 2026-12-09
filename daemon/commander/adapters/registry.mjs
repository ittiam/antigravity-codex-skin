// 1:1 移植自上游 src/server/adapters/registry.ts（ESM、零依赖、JSDoc 类型）。
import { AcpAdapter } from './acp-adapter.mjs';
import { CliAdapter } from './cli-adapter.mjs';

/** @typedef {import('../types.mjs').AgentConfig} AgentConfig */
/** @typedef {import('../types.mjs').AgentRuntimeInfo} AgentRuntimeInfo */

/**
 * @param {AgentConfig} config
 * @param {string} dataDir
 */
function defaultAdapterFactory(config, dataDir) {
  return config.protocol === 'acp'
    ? new AcpAdapter(config, undefined, dataDir)
    : new CliAdapter(config);
}

/**
 * @param {import('../store.mjs').ConfigStore} configStore
 * @param {(config: AgentConfig, dataDir: string) => import('./cli-adapter.mjs').CliAdapter | AcpAdapter} [factory]
 */
export class AdapterRegistry {
  constructor(configStore, factory) {
    this.configStore = configStore;
    /** @type {Map<string, { config: AgentConfig, isConnected(): boolean, probe(cwd?: string, force?: boolean, preferredModel?: string): Promise<import('../types.mjs').AdapterProbeResult>, runTurn(req: unknown, cb: unknown): Promise<unknown>, cancel(sessionId: string): Promise<void>, closeSession(sessionId: string): Promise<void>, dispose(): Promise<void> }>} @private */
    this.adapters = new Map();
    /** @type {Map<string, import('../types.mjs').AdapterProbeResult>} @private */
    this.lastProbes = new Map();
    this.factory = factory ?? defaultAdapterFactory;
  }

  /** @param {string} [agentId] */
  getAdapter(agentId) {
    const settings = this.configStore.getSettings();
    const targetId = agentId ?? settings.defaultAgentId;
    const config = settings.agents.find((a) => a.id === targetId);
    if (!config) {
      throw new Error(`Unknown agentId: ${targetId}`);
    }
    if (!config.enabled) {
      throw new Error(`Agent "${targetId}" is currently disabled in Agent Commander settings.`);
    }

    const existing = this.adapters.get(targetId);
    if (existing && JSON.stringify(existing.config) === JSON.stringify(config)) {
      return existing;
    }

    if (existing) {
      existing.dispose().catch(() => undefined);
    }
    const created = this.factory(config, this.configStore.dataDir);
    this.adapters.set(targetId, created);
    return created;
  }

  /** @returns {Promise<void>} */
  async syncFromConfig() {
    const settings = this.configStore.getSettings();
    const validIds = new Set(settings.agents.map((a) => a.id));

    for (const [id, adapter] of this.adapters.entries()) {
      const cfg = settings.agents.find((a) => a.id === id);
      if (!validIds.has(id) || !cfg || !cfg.enabled || JSON.stringify(adapter.config) !== JSON.stringify(cfg)) {
        this.adapters.delete(id);
        await adapter.dispose().catch(() => undefined);
      }
    }
  }

  /**
   * @param {{ cwd?: string, forceProbe?: boolean, probeDisabled?: boolean }} [options]
   * @returns {Promise<AgentRuntimeInfo[]>}
   */
  async listRuntimeInfo(options) {
    const settings = this.configStore.getSettings();
    /** @type {AgentRuntimeInfo[]} */
    const results = [];

    for (const cfg of settings.agents) {
      if (!cfg.enabled && !options?.probeDisabled) {
        const prev = this.lastProbes.get(cfg.id);
        results.push({
          id: cfg.id,
          name: cfg.name,
          description: cfg.description,
          protocol: cfg.protocol,
          enabled: cfg.enabled,
          builtin: Boolean(cfg.builtin),
          command: cfg.command,
          ...(cfg.fallbackCommands?.length
            ? { fallbackCommands: [...cfg.fallbackCommands] }
            : {}),
          args: [...cfg.args],
          installed: prev?.installed ?? false,
          resolvedExecutable: prev?.resolvedExecutable,
          connected: false,
          models: prev?.models ?? [],
          currentModel: prev?.currentModel,
          reasoningOptions: prev?.reasoningOptions ?? [],
          currentReasoningEffort: prev?.currentReasoningEffort,
          lastProbeAt: prev?.probedAt,
          probeError: prev?.error,
        });
        continue;
      }

      let adapter = this.adapters.get(cfg.id);
      if (!adapter || JSON.stringify(adapter.config) !== JSON.stringify(cfg)) {
        if (adapter) {
          await adapter.dispose().catch(() => undefined);
        }
        adapter = this.factory(cfg, this.configStore.dataDir);
        this.adapters.set(cfg.id, adapter);
      }

      const preferredModel =
        cfg.id === settings.defaultAgentId ? settings.defaultModel : undefined;
      const probe = await adapter.probe(options?.cwd, options?.forceProbe, preferredModel);
      this.lastProbes.set(cfg.id, probe);

      results.push({
        id: cfg.id,
        name: cfg.name,
        description: cfg.description,
        protocol: cfg.protocol,
        enabled: cfg.enabled,
        builtin: Boolean(cfg.builtin),
        command: cfg.command,
        ...(cfg.fallbackCommands?.length
          ? { fallbackCommands: [...cfg.fallbackCommands] }
          : {}),
        args: [...cfg.args],
        installed: probe.installed,
        resolvedExecutable: probe.resolvedExecutable,
        connected: probe.connected,
        models: probe.models,
        currentModel: probe.currentModel,
        reasoningOptions: probe.reasoningOptions,
        currentReasoningEffort: probe.currentReasoningEffort,
        lastProbeAt: probe.probedAt,
        probeError: probe.error,
      });
    }

    return results;
  }

  /** @returns {Promise<void>} */
  async dispose() {
    const all = [...this.adapters.values()];
    this.adapters.clear();
    await Promise.all(all.map((adapter) => adapter.dispose().catch(() => undefined)));
  }
}
