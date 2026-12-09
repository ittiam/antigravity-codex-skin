// agent-commander RPC 端点：供注入式 skin UI 经 file-bridge 调用。
// 对照上游 MCP server 10 个工具的语义，统一返回 { ok: true, data } 或 { ok: false, error }。
// ESM、零 npm 依赖、JSDoc 类型。

/** @typedef {import('./store.mjs').ConfigStore} ConfigStore */
/** @typedef {import('./adapters/registry.mjs').AdapterRegistry} AdapterRegistry */
/** @typedef {import('./manager.mjs').TaskManager} TaskManager */
/** @typedef {import('./types.mjs').CommanderSettings} CommanderSettings */
/** @typedef {import('./types.mjs').AgentRuntimeInfo} AgentRuntimeInfo */
/** @typedef {import('./types.mjs').PendingApproval} PendingApproval */
/** @typedef {import('./types.mjs').TaskRecord} TaskRecord */

import { ConfigStore, resolveDefaultDataDir } from './store.mjs';
import { AdapterRegistry } from './adapters/registry.mjs';
import { TaskManager } from './manager.mjs';
import { BUILTIN_AGENT_PRESETS } from './presets.mjs';

/**
 * @typedef {object} CommanderEngine
 * @property {ConfigStore} store
 * @property {AdapterRegistry} registry
 * @property {TaskManager} manager
 * @property {(method: string, params?: unknown) => Promise<RpcResult>} handleCommanderRpc
 * @property {() => Promise<void>} dispose
 */

/** @typedef {{ ok: true, data: unknown } | { ok: false, error: string }} RpcResult */

/** dataDir → 懒初始化 Promise，单例缓存（同 dataDir 复用同一引擎）。 */
/** @type {Map<string, Promise<CommanderEngine>>} @private */
const engineCache = new Map();

/**
 * @param {{ dataDir?: string }} [options]
 * @returns {Promise<CommanderEngine>}
 */
export async function createCommanderEngine({ dataDir } = {}) {
  const resolvedDataDir = dataDir || resolveDefaultDataDir();
  let cached = engineCache.get(resolvedDataDir);
  if (!cached) {
    cached = (async () => {
      const store = new ConfigStore(resolvedDataDir);
      await store.load();
      const registry = new AdapterRegistry(store);
      const manager = new TaskManager(store, registry);
      await manager.load();
      return { store, registry, manager, handleCommanderRpc, dispose };
    })().catch((error) => {
      engineCache.delete(resolvedDataDir);
      throw new Error(`Failed to initialize commander engine: ${error?.message || error}`);
    });
    engineCache.set(resolvedDataDir, cached);
  }
  return cached;

  /**
   * @param {string} method
   * @param {unknown} [params]
   * @returns {Promise<RpcResult>}
   * @this {CommanderEngine}
   */
  async function handleCommanderRpc(method, params) {
    /** @type {Record<string, any>} */
    const p = (params ?? {});
    try {
      switch (method) {
        case 'runtime.list': {
          const settings = this.store.getSettings();
          const agents = await this.registry.listRuntimeInfo({
            cwd: p.cwd,
            forceProbe: p.force === true,
            probeDisabled: false,
          });
          const tasks = this.manager.listTasks();
          const activeTasks = tasks.filter(
            (t) => t.status === 'running' || t.status === 'waiting_approval' || t.status === 'queued',
          );
          return ok({
            settings,
            agents,
            activeTasks,
            pendingApprovals: this.manager.listPendingApprovals(),
          });
        }
        case 'dashboard.get': {
          const state = await this.manager.getDashboardState({
            cwd: p.cwd,
            forceProbe: p.force === true,
          });
          return ok({ ...state, initialTab: p.tab ?? 'tasks' });
        }
        case 'task.dispatch':
          return ok(await this.manager.dispatchTask(p.input ?? p));
        case 'task.wait':
          return ok(await this.manager.waitTask(p.taskId, p.waitMs));
        case 'task.status': {
          if (p.taskId) {
            const task = this.manager.getTask(p.taskId);
            if (!task) {
              return err(`Unknown taskId: ${p.taskId}`);
            }
            return ok({ task, pendingApprovals: this.manager.listPendingApprovals() });
          }
          return ok({
            tasks: this.manager.listTasks().slice(0, 20),
            pendingApprovals: this.manager.listPendingApprovals(),
          });
        }
        case 'task.cancel':
          return ok(await this.manager.cancelTask(p.taskId));
        case 'approval.resolve':
          return ok(await this.manager.resolveApproval(p.approvalId, p.decision));
        case 'task.diff':
          return ok(
            await this.manager.inspectTaskDiff(p.taskId, { file: p.file, maxChars: p.maxChars }),
          );
        case 'task.merge':
          return ok(await this.manager.mergeTask(p.taskId, p.strategy ?? 'apply'));
        case 'task.discard':
          return ok(await this.manager.discardTask(p.taskId));
        case 'agents.save':
          return ok(await this.store.saveAgent(p.agent));
        case 'agents.delete':
          return ok(await this.store.deleteAgent(p.id));
        case 'permissions.settings': {
          const patch = p.patch ?? p;
          const current = this.store.getSettings();
          return ok(await this.store.updateSettings({ ...current, ...patch }));
        }
        case 'presets.list':
          return ok(BUILTIN_AGENT_PRESETS);
        default:
          return err(`Unknown method ${method} for commander.`);
      }
    } catch (error) {
      return err(String(error?.message || error));
    }
  }

  /** @returns {Promise<void>} */
  async function dispose() {
    engineCache.delete(resolvedDataDir);
    await this.registry.dispose();
  }
}

/** @param {unknown} data @returns {RpcResult} */
function ok(data) {
  return { ok: true, data };
}

/** @param {string} error @returns {RpcResult} */
function err(error) {
  return { ok: false, error };
}
