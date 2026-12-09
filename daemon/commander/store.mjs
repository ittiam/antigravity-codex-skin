// 1:1 移植自上游 src/server/config/store.ts（ESM、零依赖）。
// 上游 zod 校验改写为等价手写校验引擎：issue 结构（code/path/expected/received/
// minimum/maximum/validation）与错误文案对齐 zod v3.25 英文 locale；
// 解析失败抛出 SchemaError，其 message 为 JSON.stringify(issues, null, 2)，
// 与 ZodError.message 完全同构，供 load() 的 catch 与 MCP 层按原样消费。

import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILTIN_AGENT_PRESETS } from './presets.mjs';

/** @typedef {import('./types.mjs').AgentConfig} AgentConfig */
/** @typedef {import('./types.mjs').CliAdapterOptions} CliAdapterOptions */
/** @typedef {import('./types.mjs').CliPermissionTier} CliPermissionTier */
/** @typedef {import('./types.mjs').CommanderSettings} CommanderSettings */
/** @typedef {import('./types.mjs').PermissionTier} PermissionTier */

const AGENT_ID_REGEX = /^[a-zA-Z0-9_-]+$/;
const PERMISSION_TIERS = ['read-only', 'workspace-write', 'workspace-exec', 'full-access'];

/**
 * zod ParsedType 等价：返回 zod 风格类型名（仅覆盖 JSON 数据可达的分支）。
 * @param {unknown} v
 */
function typeName(v) {
  if (v === undefined) return 'undefined';
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  switch (typeof v) {
    case 'string':
      return 'string';
    case 'number':
      return Number.isNaN(v) ? 'nan' : 'number';
    case 'boolean':
      return 'boolean';
    case 'bigint':
      return 'bigint';
    case 'symbol':
      return 'symbol';
    case 'function':
      return 'function';
    default:
      return 'object';
  }
}

/** @param {string} path 等价 zod issue.path 的 JSON path 数组的序列化前缀 */
function invalidType(path, expected, received) {
  return {
    code: 'invalid_type',
    expected,
    received,
    path,
    message: received === 'undefined' ? 'Required' : `Expected ${expected}, received ${received}`,
  };
}

/** 与 ZodError 同构：issues 数组 + message 为 JSON 文本。 */
export class SchemaError extends Error {
  /** @param {Array<Record<string, unknown>>} issues */
  constructor(issues) {
    super();
    this.issues = issues;
    this.name = 'SchemaError';
  }
  get message() {
    return JSON.stringify(this.issues, null, 2);
  }
}

// —— 基础校验器：合法时返回值，非法时向 issues 累积并返回 undefined ——

/** @param {any} v @param {unknown[]} path @param {any[]} issues */
function str(v, path, issues, opts = {}) {
  const t = typeName(v);
  if (t !== 'string') {
    issues.push(invalidType([...path], 'string', t));
    return undefined;
  }
  if (opts.min !== undefined && v.length < opts.min) {
    issues.push({
      code: 'too_small',
      minimum: opts.min,
      type: 'string',
      inclusive: true,
      exact: false,
      path: [...path],
      message: `String must contain at least ${opts.min} character(s)`,
    });
  }
  if (opts.regex && !opts.regex.test(v)) {
    issues.push({
      code: 'invalid_string',
      validation: 'regex',
      path: [...path],
      message: 'Invalid',
    });
  }
  return v;
}

/** @param {any} v @param {unknown[]} path @param {any[]} issues */
function bool(v, path, issues) {
  if (typeof v !== 'boolean') {
    issues.push(invalidType([...path], 'boolean', typeName(v)));
    return undefined;
  }
  return v;
}

/** @param {any} v @param {unknown[]} path @param {any[]} issues */
function num(v, path, issues, opts = {}) {
  const t = typeName(v);
  if (t !== 'number') {
    issues.push(invalidType([...path], 'number', t));
    return undefined;
  }
  if (opts.int && !Number.isInteger(v)) {
    issues.push({
      code: 'invalid_type',
      expected: 'integer',
      received: 'float',
      path: [...path],
      message: 'Expected integer, received float',
    });
  }
  if (opts.min !== undefined && v < opts.min) {
    issues.push({
      code: 'too_small',
      minimum: opts.min,
      type: 'number',
      inclusive: true,
      exact: false,
      path: [...path],
      message: `Number must be greater than or equal to ${opts.min}`,
    });
  }
  if (opts.max !== undefined && v > opts.max) {
    issues.push({
      code: 'too_big',
      maximum: opts.max,
      type: 'number',
      inclusive: true,
      exact: false,
      path: [...path],
      message: `Number must be less than or equal to ${opts.max}`,
    });
  }
  return v;
}

/** @param {any} v @param {unknown[]} path @param {any[]} issues */
function enm(v, path, issues, options) {
  const t = typeName(v);
  if (t !== 'string') {
    issues.push(invalidType([...path], 'string', t));
    return undefined;
  }
  if (!options.includes(v)) {
    issues.push({
      code: 'invalid_enum_value',
      options,
      path: [...path],
      message: `Invalid enum value. Expected ${options.map((o) => `'${o}'`).join(' | ')}, received '${v}'`,
    });
    return undefined;
  }
  return v;
}

/** z.array(z.string())，可选元素级约束。 @param {any} v */
function strArr(v, path, issues, elemOpts = {}) {
  const t = typeName(v);
  if (t !== 'array') {
    issues.push(invalidType([...path], 'array', t));
    return undefined;
  }
  for (let i = 0; i < v.length; i++) {
    str(v[i], [...path, i], issues, elemOpts);
  }
  return v;
}

/** z.record(z.string(), z.string())。 @param {any} v */
function recordString(v, path, issues) {
  const t = typeName(v);
  if (t !== 'object') {
    issues.push(invalidType([...path], 'object', t));
    return undefined;
  }
  for (const key of Object.keys(v)) {
    if (typeof v[key] !== 'string') {
      issues.push(invalidType([...path, key], 'string', typeName(v[key])));
    }
  }
  return { ...v };
}

/** z.object 的存在性入口：非 plain object 时记录 issue 并返回 undefined。 @param {any} v */
function objectBody(v, path, issues) {
  const t = typeName(v);
  if (t !== 'object') {
    issues.push(invalidType([...path], 'object', t));
    return undefined;
  }
  return v;
}

/**
 * CliPermissionArgsSchema：各 permission tier 的可选 string[]。
 * @param {any} v @param {unknown[]} path @param {any[]} issues
 */
function parseCliPermissionArgs(v, path, issues) {
  if (v === undefined) return undefined;
  if (objectBody(v, path, issues) === undefined) return undefined;
  /** @type {Record<string, string[] | undefined>} */
  const out = {};
  for (const tier of PERMISSION_TIERS) {
    if (v[tier] !== undefined) {
      const arr = strArr(v[tier], [...path, tier], issues);
      if (arr !== undefined) out[tier] = arr;
    }
  }
  return out;
}

/**
 * CliAdapterOptionsSchema。
 * @param {any} v @param {unknown[]} path @param {any[]} issues
 */
function parseCliAdapterOptions(v, path, issues) {
  if (v === undefined) return undefined;
  if (objectBody(v, path, issues) === undefined) return undefined;
  /** @type {Record<string, any>} */
  const out = {};
  const promptVia = enm(v.promptVia, [...path, 'promptVia'], issues, ['arg', 'stdin']);
  if (promptVia !== undefined) out.promptVia = promptVia;
  const argsTemplate = strArr(v.argsTemplate, [...path, 'argsTemplate'], issues);
  if (argsTemplate !== undefined) out.argsTemplate = argsTemplate;
  if (v.resumeArgsTemplate !== undefined) {
    const resume = strArr(v.resumeArgsTemplate, [...path, 'resumeArgsTemplate'], issues);
    if (resume !== undefined) out.resumeArgsTemplate = resume;
  }
  const outputFormat = enm(v.outputFormat, [...path, 'outputFormat'], issues, ['text', 'ndjson']);
  if (outputFormat !== undefined) out.outputFormat = outputFormat;
  if (v.ndjsonDialect !== undefined) {
    const dialect = enm(
      v.ndjsonDialect,
      [...path, 'ndjsonDialect'],
      issues,
      ['dsh', 'claude', 'codex', 'gemini', 'generic'],
    );
    if (dialect !== undefined) out.ndjsonDialect = dialect;
  }
  if (v.sessionIdField !== undefined) {
    const field = str(v.sessionIdField, [...path, 'sessionIdField'], issues);
    if (field !== undefined) out.sessionIdField = field;
  }
  if (v.permissionArgs !== undefined) {
    const perm = parseCliPermissionArgs(v.permissionArgs, [...path, 'permissionArgs'], issues);
    if (perm !== undefined) out.permissionArgs = perm;
  }
  return out;
}

/**
 * AgentConfigSchema（parse 会剥离未知键、应用 args/enabled 默认值）。
 * @param {any} v @param {unknown[]} path @param {any[]} issues
 */
function parseAgentConfig(v, path, issues) {
  if (objectBody(v, path, issues) === undefined) return undefined;
  /** @type {Record<string, any>} */
  const out = {};
  const id = str(v.id, [...path, 'id'], issues, { min: 1, regex: AGENT_ID_REGEX });
  if (id !== undefined) out.id = id;
  const name = str(v.name, [...path, 'name'], issues, { min: 1 });
  if (name !== undefined) out.name = name;
  if (v.description !== undefined) {
    const description = str(v.description, [...path, 'description'], issues);
    if (description !== undefined) out.description = description;
  }
  const protocol = enm(v.protocol, [...path, 'protocol'], issues, ['acp', 'cli']);
  if (protocol !== undefined) out.protocol = protocol;
  const command = str(v.command, [...path, 'command'], issues, { min: 1 });
  if (command !== undefined) out.command = command;
  if (v.fallbackCommands !== undefined) {
    const fallback = strArr(v.fallbackCommands, [...path, 'fallbackCommands'], issues, { min: 1 });
    if (fallback !== undefined) out.fallbackCommands = fallback;
  }
  out.args = v.args === undefined ? [] : (strArr(v.args, [...path, 'args'], issues) ?? []);
  if (v.env !== undefined) {
    const env = recordString(v.env, [...path, 'env'], issues);
    if (env !== undefined) out.env = env;
  }
  out.enabled = v.enabled === undefined ? true : (bool(v.enabled, [...path, 'enabled'], issues) ?? true);
  if (v.builtin !== undefined) {
    const builtin = bool(v.builtin, [...path, 'builtin'], issues);
    if (builtin !== undefined) out.builtin = builtin;
  }
  if (v.cliOptions !== undefined) {
    const cliOptions = parseCliAdapterOptions(v.cliOptions, [...path, 'cliOptions'], issues);
    if (cliOptions !== undefined) out.cliOptions = cliOptions;
  }
  return out;
}

/**
 * 上游 `export const AgentConfigSchema = z.object({...})` 的等价物：
 * 保留 parse/safeParse 接口形状，供依赖方（session-store 等）按 .success/.data/.error 消费。
 */
export const AgentConfigSchema = {
  /** @param {unknown} input */
  parse(input) {
    const issues = [];
    const value = parseAgentConfig(input, [], issues);
    if (issues.length > 0) throw new SchemaError(issues);
    return value;
  },
  /** @param {unknown} input */
  safeParse(input) {
    const issues = [];
    const value = parseAgentConfig(input, [], issues);
    if (issues.length > 0) return { success: false, error: new SchemaError(issues) };
    return { success: true, data: value };
  },
};

/**
 * CommanderSettingsSchema（strip 模式 + 默认值）。
 * @param {any} v @param {any[]} issues
 */
function parseCommanderSettings(v, issues) {
  if (objectBody(v, [], issues) === undefined) return undefined;
  /** @type {Record<string, any>} */
  const out = {};
  out.commanderEnabled =
    v.commanderEnabled === undefined
      ? true
      : (bool(v.commanderEnabled, ['commanderEnabled'], issues) ?? true);
  out.defaultPermission =
    v.defaultPermission === undefined
      ? 'workspace-write'
      : (enm(v.defaultPermission, ['defaultPermission'], issues, [
          'read-only',
          'workspace-write',
          'full-access',
        ]) ?? 'workspace-write');
  out.defaultAgentId =
    v.defaultAgentId === undefined
      ? 'dsh'
      : (str(v.defaultAgentId, ['defaultAgentId'], issues, { min: 1 }) ?? 'dsh');
  if (v.defaultModel !== undefined) {
    const model = str(v.defaultModel, ['defaultModel'], issues);
    if (model !== undefined) out.defaultModel = model;
  }
  if (v.defaultReasoningEffort !== undefined) {
    const effort = str(v.defaultReasoningEffort, ['defaultReasoningEffort'], issues);
    if (effort !== undefined) out.defaultReasoningEffort = effort;
  }
  out.autoWorktree =
    v.autoWorktree === undefined ? true : (bool(v.autoWorktree, ['autoWorktree'], issues) ?? true);
  out.defaultWaitMs =
    v.defaultWaitMs === undefined
      ? 120000
      : (num(v.defaultWaitMs, ['defaultWaitMs'], issues, { int: true, min: 0, max: 150000 }) ?? 120000);
  const agents =
    v.agents === undefined
      ? []
      : (parseAgentArray(v.agents, ['agents'], issues) ?? []);
  out.agents = agents;
  return out;
}

/** @param {any} v @param {unknown[]} path @param {any[]} issues */
function parseAgentArray(v, path, issues) {
  const t = typeName(v);
  if (t !== 'array') {
    issues.push(invalidType([...path], 'array', t));
    return undefined;
  }
  return v.map((item, i) => parseAgentConfig(item, [...path, i], issues));
}

/**
 * @typedef {object} ResolveDefaultDataDirOptions
 * @property {string} [hostHint]
 * @property {NodeJS.ProcessEnv} [env]
 * @property {string} [homeDir]
 * @property {string} [moduleDir]
 */

/** Matches `<qoderRoot>/plugins/cache/...` where qoderRoot ends in `.qoder` or `.qoder-cn`. */
const QODER_CACHE_PATH_PATTERN = /^(.*[\\/]\.qoder(?:-cn)?)[\\/]plugins[\\/]cache[\\/]/i;

/**
 * Hosts may pass unexpanded `${VAR}` templates through `--data-dir` / env (for
 * example `${PLUGIN_DATA}` from mcp_config.json). Those must be treated as unset
 * instead of being written to a literal `${...}` directory.
 * @param {string | undefined} value
 */
function readDirSetting(value) {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes('${')) return undefined;
  return trimmed;
}

/** @param {string | undefined} value */
function hasEnvValue(value) {
  return Boolean(value && value.trim());
}

/**
 * Resolve the persistent data directory for Agent Commander.
 *
 * Order: explicit Agent Commander override, host-injected plugin data
 * (Antigravity `${PLUGIN_DATA}`, Qoder `${QODER_PLUGIN_DATA}`), Qoder config
 * root when running inside Qoder, then the Antigravity plugin-data default.
 * @param {ResolveDefaultDataDirOptions} [options]
 */
export function resolveDefaultDataDir(options = {}) {
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? os.homedir();
  const moduleDir = options.moduleDir ?? path.dirname(fileURLToPath(import.meta.url));

  const explicitDir =
    readDirSetting(env.AGENT_COMMANDER_DATA_DIR) ??
    readDirSetting(env.PLUGIN_DATA) ??
    readDirSetting(env.QODER_PLUGIN_DATA);
  if (explicitDir) {
    return path.resolve(explicitDir);
  }

  const hostHint = options.hostHint?.trim().toLowerCase();
  const moduleDirQoderRoot = QODER_CACHE_PATH_PATTERN.exec(moduleDir)?.[1];
  const isQoderHost =
    hostHint === 'qoder' ||
    hasEnvValue(env.QODER_CONFIG_DIR) ||
    hasEnvValue(env.QODERCN_CONFIG_DIR) ||
    hasEnvValue(env.QODER_HOME) ||
    hasEnvValue(env.QODER_PLUGIN_ROOT) ||
    Boolean(moduleDirQoderRoot);

  if (isQoderHost) {
    const cliHome = readDirSetting(env.QODER_CLI_HOME);
    const cliDirName = readDirSetting(env.QODER_CONFIG_DIR_NAME);
    const qoderConfigRoot =
      readDirSetting(env.QODER_CONFIG_DIR) ??
      readDirSetting(env.QODERCN_CONFIG_DIR) ??
      readDirSetting(env.QODER_HOME) ??
      (cliHome && cliDirName ? path.join(cliHome, cliDirName) : undefined) ??
      moduleDirQoderRoot ??
      (existsSync(path.join(homeDir, '.qoder-cn')) && !existsSync(path.join(homeDir, '.qoder'))
        ? path.join(homeDir, '.qoder-cn')
        : path.join(homeDir, '.qoder'));

    return path.join(qoderConfigRoot, 'plugins', 'data', 'agent-commander');
  }

  return path.join(homeDir, '.gemini', 'config', 'plugin-data', 'agent-commander');
}

/**
 * @param {Partial<Record<CliPermissionTier, string[]>>} [permissionArgs]
 * @returns {Partial<Record<CliPermissionTier, string[]>> | undefined}
 */
function clonePermissionArgs(permissionArgs) {
  if (!permissionArgs) return undefined;
  /** @type {Partial<Record<CliPermissionTier, string[]>>} */
  const cloned = {};
  for (const tier of PERMISSION_TIERS) {
    const args = permissionArgs[tier];
    if (args) {
      cloned[tier] = [...args];
    }
  }
  return cloned;
}

/** @param {AgentConfig} agent @returns {AgentConfig} */
export function cloneAgentConfig(agent) {
  return {
    ...agent,
    ...(agent.fallbackCommands ? { fallbackCommands: [...agent.fallbackCommands] } : {}),
    args: [...agent.args],
    ...(agent.env ? { env: { ...agent.env } } : {}),
    ...(agent.cliOptions
      ? {
          cliOptions: {
            ...agent.cliOptions,
            argsTemplate: [...agent.cliOptions.argsTemplate],
            ...(agent.cliOptions.resumeArgsTemplate
              ? { resumeArgsTemplate: [...agent.cliOptions.resumeArgsTemplate] }
              : {}),
            ...(agent.cliOptions.permissionArgs
              ? { permissionArgs: clonePermissionArgs(agent.cliOptions.permissionArgs) }
              : {}),
          },
        }
      : {}),
  };
}

/** @param {CliAdapterOptions} [options] */
export function isLegacyStockGeminiCliOptions(options) {
  if (!options) return false;
  return (
    options.promptVia === 'arg' &&
    options.outputFormat === 'text' &&
    options.argsTemplate.length === 2 &&
    options.argsTemplate[0] === '-p' &&
    options.argsTemplate[1] === '{{prompt}}' &&
    !options.resumeArgsTemplate &&
    !options.ndjsonDialect &&
    !options.sessionIdField &&
    !options.permissionArgs
  );
}

/** @returns {CommanderSettings} */
export function createDefaultSettings() {
  return {
    commanderEnabled: true,
    defaultPermission: 'workspace-write',
    defaultAgentId: 'dsh',
    autoWorktree: true,
    defaultWaitMs: 120000,
    agents: BUILTIN_AGENT_PRESETS.map((preset) => cloneAgentConfig(preset)),
  };
}

/** @param {AgentConfig[]} savedAgents @returns {AgentConfig[]} */
function mergeAgentsWithBuiltins(savedAgents) {
  const byId = new Map();
  for (const preset of BUILTIN_AGENT_PRESETS) {
    byId.set(preset.id, cloneAgentConfig(preset));
  }

  for (const agent of savedAgents) {
    const builtin = byId.get(agent.id);
    if (builtin) {
      const clonedSaved = cloneAgentConfig(agent);
      const merged = {
        ...builtin,
        ...clonedSaved,
        builtin: true,
        ...(clonedSaved.fallbackCommands === undefined && builtin.fallbackCommands
          ? { fallbackCommands: [...builtin.fallbackCommands] }
          : {}),
      };
      if (
        agent.id === 'gemini-cli' &&
        isLegacyStockGeminiCliOptions(clonedSaved.cliOptions) &&
        builtin.cliOptions
      ) {
        merged.cliOptions = cloneAgentConfig(builtin).cliOptions;
        if (clonedSaved.description === 'Google Gemini CLI non-interactive mode fallback.') {
          merged.description = builtin.description;
        }
      }
      byId.set(agent.id, merged);
    } else {
      byId.set(agent.id, { ...cloneAgentConfig(agent), builtin: false });
    }
  }

  return [...byId.values()];
}

/** @param {string} filePath @param {unknown} data */
export async function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}`;
  await writeFile(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  await rename(tmpPath, filePath);
}

/**
 * @typedef {object} SettingsUpdatePatch
 * @property {boolean} [commanderEnabled]
 * @property {PermissionTier} [defaultPermission]
 * @property {string} [defaultAgentId]
 * @property {string | null} [defaultModel]
 * @property {string | null} [defaultReasoningEffort]
 * @property {boolean} [autoWorktree]
 * @property {number} [defaultWaitMs]
 */

export class ConfigStore {
  constructor(dataDir) {
    /** @readonly */ this.dataDir = path.resolve(dataDir ?? resolveDefaultDataDir());
    /** @readonly */ this.configPath = path.join(this.dataDir, 'config.json');
    /** @type {CommanderSettings} @private */ this.settings = createDefaultSettings();
    /** @private */ this.writeQueue = Promise.resolve();
  }

  /** @returns {Promise<CommanderSettings>} */
  async load() {
    await mkdir(this.dataDir, { recursive: true });
    if (!existsSync(this.configPath)) {
      this.settings = createDefaultSettings();
      await this.save();
      return this.getSettings();
    }

    try {
      const raw = await readFile(this.configPath, 'utf8');
      const parsedJson = JSON.parse(raw);
      const issues = [];
      const validated = parseCommanderSettings(parsedJson, issues);
      if (validated === undefined) throw new SchemaError(issues);
      const mergedAgents = mergeAgentsWithBuiltins(validated.agents);
      const defaultAgentExists = mergedAgents.some((a) => a.id === validated.defaultAgentId);
      this.settings = {
        ...validated,
        defaultAgentId: defaultAgentExists ? validated.defaultAgentId : 'dsh',
        agents: mergedAgents,
      };
    } catch (error) {
      process.stderr.write(
        `[agent-commander] Failed to load config.json, using defaults: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      this.settings = createDefaultSettings();
    }
    return this.getSettings();
  }

  /** @returns {CommanderSettings} */
  getSettings() {
    return structuredClone(this.settings);
  }

  /** @param {string} agentId @returns {AgentConfig | undefined} */
  getAgent(agentId) {
    const found = this.settings.agents.find((a) => a.id === agentId);
    return found ? structuredClone(found) : undefined;
  }

  /** @param {SettingsUpdatePatch} patch @returns {Promise<CommanderSettings>} */
  async updateSettings(patch) {
    const next = {
      ...this.settings,
      ...(patch.commanderEnabled !== undefined ? { commanderEnabled: patch.commanderEnabled } : {}),
      ...(patch.defaultPermission !== undefined ? { defaultPermission: patch.defaultPermission } : {}),
      ...(patch.defaultAgentId !== undefined ? { defaultAgentId: patch.defaultAgentId } : {}),
      ...(patch.autoWorktree !== undefined ? { autoWorktree: patch.autoWorktree } : {}),
      ...(patch.defaultWaitMs !== undefined
        ? { defaultWaitMs: Math.max(0, Math.min(150000, Math.round(patch.defaultWaitMs))) }
        : {}),
    };

    if (patch.defaultModel === null || patch.defaultModel === '') {
      delete next.defaultModel;
    } else if (patch.defaultModel !== undefined) {
      next.defaultModel = patch.defaultModel;
    }

    if (patch.defaultReasoningEffort === null || patch.defaultReasoningEffort === '') {
      delete next.defaultReasoningEffort;
    } else if (patch.defaultReasoningEffort !== undefined) {
      next.defaultReasoningEffort = patch.defaultReasoningEffort;
    }

    if (!next.agents.some((a) => a.id === next.defaultAgentId)) {
      throw new Error(`Unknown defaultAgentId: ${next.defaultAgentId}`);
    }

    this.settings = next;
    await this.save();
    return this.getSettings();
  }

  /** @param {AgentConfig} input @returns {Promise<CommanderSettings>} */
  async saveAgent(input) {
    const parsed = AgentConfigSchema.parse(input);
    const isBuiltin = BUILTIN_AGENT_PRESETS.some((p) => p.id === parsed.id);
    const normalized = {
      ...parsed,
      builtin: isBuiltin,
    };

    const existingIdx = this.settings.agents.findIndex((a) => a.id === normalized.id);
    const agents = [...this.settings.agents];
    if (existingIdx >= 0) {
      agents[existingIdx] = normalized;
    } else {
      agents.push(normalized);
    }

    this.settings = {
      ...this.settings,
      agents,
    };
    await this.save();
    return this.getSettings();
  }

  /** @param {string} agentId @returns {Promise<CommanderSettings>} */
  async deleteAgent(agentId) {
    const target = this.settings.agents.find((a) => a.id === agentId);
    if (!target) {
      throw new Error(`Agent not found: ${agentId}`);
    }
    if (target.builtin) {
      throw new Error(`Built-in agent "${agentId}" cannot be deleted; disable it instead.`);
    }

    const agents = this.settings.agents.filter((a) => a.id !== agentId);
    const defaultAgentId =
      this.settings.defaultAgentId === agentId ? 'dsh' : this.settings.defaultAgentId;

    this.settings = {
      ...this.settings,
      defaultAgentId,
      agents,
    };
    await this.save();
    return this.getSettings();
  }

  /** @returns {Promise<void>} @private */
  async save() {
    const snapshot = structuredClone(this.settings);
    this.writeQueue = this.writeQueue
      .catch(() => undefined)
      .then(() => atomicWriteJson(this.configPath, snapshot));
    await this.writeQueue;
  }
}
