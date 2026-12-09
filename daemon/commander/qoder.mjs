// 移植自上游 src/server/config/qoder-discovery.ts（1:1 语义，类型改 JSDoc）。
import { execFile } from 'node:child_process';
import { statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * @typedef {object} QoderDesktopDiscoveryResult
 * @property {string} runtimePath
 * @property {'cn' | 'global'} edition
 * @property {string} [configDir]
 * @property {string} source
 */

/**
 * @typedef {object} QoderDesktopDiscoveryOptions
 * @property {NodeJS.ProcessEnv} [env]
 * @property {NodeJS.Platform} [platform]
 * @property {string} [homeDir]
 * @property {string[]} [registryAppDirs]
 * @property {boolean} [skipRegistry]
 */

export const QODER_DESKTOP_COMMAND = 'qoder-desktop';
export const QODER_CLI_COMMANDS = ['qodercli', 'qoderclicn'];

const QODER_CN_SDK = '@qoder-ai/qoder-cn-agent-sdk';
const QODER_GLOBAL_SDK = '@qoder-ai/qoder-agent-sdk';
const WORKER_RUNTIME = 'dist/_worker/qoder-worker-runtime.obf.mjs';

/** @type {Array<{ edition: 'cn' | 'global'; relativePath: string }>} */
const DESKTOP_RUNTIME_CANDIDATES = [
  {
    edition: 'cn',
    relativePath: `resources/app.asar.unpacked/node_modules/${QODER_CN_SDK}/${WORKER_RUNTIME}`,
  },
  {
    edition: 'global',
    relativePath: `resources/app.asar.unpacked/node_modules/${QODER_GLOBAL_SDK}/${WORKER_RUNTIME}`,
  },
  {
    edition: 'cn',
    relativePath: `Contents/Resources/app.asar.unpacked/node_modules/${QODER_CN_SDK}/${WORKER_RUNTIME}`,
  },
  {
    edition: 'global',
    relativePath: `Contents/Resources/app.asar.unpacked/node_modules/${QODER_GLOBAL_SDK}/${WORKER_RUNTIME}`,
  },
];

const UNINSTALL_REGISTRY_KEYS = [
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
];

const REGISTRY_VALUE_RE =
  /^\s*(InstallLocation|DisplayIcon|UninstallString)\s+REG_(?:SZ|EXPAND_SZ)\s+(.+?)\s*$/i;

/** @type {string[] | undefined} */
let registryAppDirsCache;
/** @type {Promise<string[]> | undefined} */
let registryAppDirsPromise;

export function clearQoderDiscoveryCache() {
  registryAppDirsCache = undefined;
  registryAppDirsPromise = undefined;
}

function getEnv(env, name) {
  const direct = env[name];
  if (typeof direct === 'string' && direct.trim()) {
    return direct.trim();
  }
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === lower && typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }
  return undefined;
}

function stripKnownExtension(value) {
  return value.replace(/\.(?:exe|cmd|bat)$/i, '');
}

function commandBasename(command) {
  const trimmed = command.trim().replace(/^["']|["']$/g, '');
  const base = trimmed.split(/[\\/]/).pop() ?? trimmed;
  return stripKnownExtension(base);
}

/**
 * @param {string} command
 * @returns {boolean}
 */
export function isQoderDesktopCommand(command) {
  const base = commandBasename(command).toLowerCase();
  return base === QODER_DESKTOP_COMMAND || base === 'qoder-cn-desktop';
}

/**
 * @param {string} command
 * @returns {boolean}
 */
export function isQoderCliCommand(command) {
  const base = commandBasename(command).toLowerCase();
  return QODER_CLI_COMMANDS.includes(base);
}

function isExistingFile(filePath) {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isExistingDirectory(dirPath) {
  try {
    return statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function expandHome(value, homeDir) {
  if (value === '~') {
    return homeDir;
  }
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return path.join(homeDir, value.slice(2));
  }
  return value;
}

/**
 * @param {string} appDir
 * @param {'cn' | 'global'} [preferEdition]
 * @returns {{ runtimePath: string; edition: 'cn' | 'global' } | undefined}
 */
export function resolveQoderDesktopRuntimeFromAppDir(appDir, preferEdition) {
  if (!appDir) {
    return undefined;
  }

  const candidates =
    preferEdition === 'global'
      ? [...DESKTOP_RUNTIME_CANDIDATES].sort((a, b) =>
          a.edition === b.edition ? 0 : a.edition === 'global' ? -1 : 1,
        )
      : DESKTOP_RUNTIME_CANDIDATES;

  for (const candidate of candidates) {
    const runtimePath = path.join(appDir, candidate.relativePath);
    if (isExistingFile(runtimePath)) {
      return { runtimePath, edition: candidate.edition };
    }
  }
  return undefined;
}

/**
 * @param {string} filePath
 * @returns {'cn' | 'global' | undefined}
 */
export function inferQoderEditionFromRuntimePath(filePath) {
  const normalized = filePath.replace(/\\/g, '/').toLowerCase();
  if (
    normalized.includes('qoder-cn-agent-sdk') ||
    normalized.includes('qoderclicn') ||
    normalized.includes('qoder cn') ||
    normalized.includes('qoder cli cn')
  ) {
    return 'cn';
  }
  if (
    normalized.includes('qoder-agent-sdk') ||
    normalized.includes('qodercli') ||
    normalized.includes('qoder cli')
  ) {
    return 'global';
  }
  return undefined;
}

function hasCnConfigEnv(env) {
  return Boolean(
    getEnv(env, 'QODERCN_CONFIG_DIR') ||
      getEnv(env, 'QODERCN_CLI_HOME') ||
      getEnv(env, 'QODERCN_CONFIG_DIR_NAME') ||
      getEnv(env, 'QODER_CN_DIR'),
  );
}

function resolveCnConfigDir(env, homeDir) {
  const cnConfigDir = getEnv(env, 'QODERCN_CONFIG_DIR');
  if (cnConfigDir) {
    return expandHome(cnConfigDir, homeDir);
  }

  const sharedConfigDir = getEnv(env, 'QODER_CONFIG_DIR');
  if (sharedConfigDir) {
    const expanded = expandHome(sharedConfigDir, homeDir);
    // QODER_CONFIG_DIR is shared by both editions. A plain `~/.qoder` belongs
    // to the Global edition; any other explicit path is treated as CN's own.
    const baseName =
      expanded
        .replace(/\\/g, '/')
        .replace(/\/+$/, '')
        .split('/')
        .pop()
        ?.toLowerCase() ?? '';
    if (baseName !== '.qoder') {
      return expanded;
    }
  }

  const cnCliHome = getEnv(env, 'QODERCN_CLI_HOME');
  if (cnCliHome) {
    const configName = getEnv(env, 'QODERCN_CONFIG_DIR_NAME') ?? '.qoder-cn';
    return path.join(expandHome(cnCliHome, homeDir), configName);
  }

  const defaultName = getEnv(env, 'QODERCN_CONFIG_DIR_NAME') ?? '.qoder-cn';
  const defaultDir = path.join(homeDir, defaultName);
  if (hasCnConfigEnv(env) || isExistingDirectory(defaultDir)) {
    return defaultDir;
  }
  return undefined;
}

function resolveGlobalConfigDir(env, homeDir) {
  const sharedConfigDir = getEnv(env, 'QODER_CONFIG_DIR');
  if (sharedConfigDir) {
    return expandHome(sharedConfigDir, homeDir);
  }

  const cliHome = getEnv(env, 'QODER_CLI_HOME');
  if (cliHome) {
    const configName = getEnv(env, 'QODER_CONFIG_DIR_NAME') ?? '.qoder';
    return path.join(expandHome(cliHome, homeDir), configName);
  }

  const defaultName = getEnv(env, 'QODER_CONFIG_DIR_NAME') ?? '.qoder';
  const defaultDir = path.join(homeDir, defaultName);
  const hasExplicitEnv = Boolean(
    getEnv(env, 'QODER_CONFIG_DIR') ||
      getEnv(env, 'QODER_CLI_HOME') ||
      getEnv(env, 'QODER_CONFIG_DIR_NAME'),
  );
  if (hasExplicitEnv || isExistingDirectory(defaultDir)) {
    return defaultDir;
  }
  return undefined;
}

/**
 * @param {'cn' | 'global'} [edition]
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [homeDir]
 * @returns {string | undefined}
 */
export function resolveDefaultQoderConfigDir(
  edition,
  env = process.env,
  homeDir = os.homedir(),
) {
  const effectiveEdition = edition ?? (hasCnConfigEnv(env) ? 'cn' : 'global');
  return effectiveEdition === 'cn'
    ? resolveCnConfigDir(env, homeDir)
    : resolveGlobalConfigDir(env, homeDir);
}

function resolveEditionForRuntime(runtimePath, env) {
  return inferQoderEditionFromRuntimePath(runtimePath) ?? (hasCnConfigEnv(env) ? 'cn' : 'global');
}

function buildDiscoveryResult(runtimePath, edition, source, env, homeDir) {
  const configDir = resolveDefaultQoderConfigDir(edition, env, homeDir);
  return {
    runtimePath,
    edition,
    ...(configDir ? { configDir } : {}),
    source,
  };
}

function windowsStandardAppDirs(env) {
  const dirs = [];
  const localAppData = getEnv(env, 'LOCALAPPDATA');
  if (localAppData) {
    dirs.push(path.join(localAppData, 'Programs', 'Qoder CN'));
    dirs.push(path.join(localAppData, 'Programs', 'Qoder'));
  }
  const programFiles = getEnv(env, 'PROGRAMFILES') ?? getEnv(env, 'PROGRAMW6432');
  if (programFiles) {
    dirs.push(path.join(programFiles, 'Qoder CN'));
    dirs.push(path.join(programFiles, 'Qoder'));
  }
  dirs.push('C:\\Qoder CN', 'D:\\Qoder CN', 'C:\\Qoder', 'D:\\Qoder');
  return dirs;
}

function standardAppDirs(platform, env, homeDir) {
  if (platform === 'win32') {
    return windowsStandardAppDirs(env);
  }
  if (platform === 'darwin') {
    return [
      '/Applications/Qoder CN.app',
      '/Applications/Qoder.app',
      path.join(homeDir, 'Applications', 'Qoder CN.app'),
      path.join(homeDir, 'Applications', 'Qoder.app'),
    ];
  }
  return [
    '/opt/Qoder CN',
    '/opt/Qoder',
    '/usr/lib/qoder-cn',
    '/usr/lib/qoder',
    path.join(homeDir, '.local', 'share', 'Qoder CN'),
    path.join(homeDir, '.local', 'share', 'Qoder'),
  ];
}

function expandWindowsEnv(value, env) {
  return value.replace(/%([^%]+)%/g, (match, name) => getEnv(env, name) ?? match);
}

function stripQuotes(value) {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function extractRegistryPath(value) {
  let candidate = value.trim();
  if (!candidate) {
    return undefined;
  }

  if (candidate.startsWith('"')) {
    const end = candidate.indexOf('"', 1);
    if (end > 1) {
      candidate = candidate.slice(1, end);
    }
  } else {
    const executableMatch = candidate.match(/^(.+?\.(?:exe|com|bat|cmd|msi|ico))(?:\s|,|$)/i);
    candidate = executableMatch?.[1] ?? candidate.split(/\s+/)[0] ?? candidate;
  }

  // DisplayIcon may carry an icon index, e.g. "C:\Qoder\icon.ico",0
  candidate = candidate.replace(/,\s*-?\d+$/, '').trim();
  return candidate || undefined;
}

function extractRegistryCandidateDirs(output, env) {
  const dirs = [];
  for (const line of output.split(/\r?\n/)) {
    const match = line.match(REGISTRY_VALUE_RE);
    if (!match || !match[1] || !match[2]) {
      continue;
    }
    const valueName = match[1].toLowerCase();
    const rawValue = expandWindowsEnv(stripQuotes(match[2]), env);

    if (valueName === 'installlocation') {
      if (rawValue) {
        dirs.push(rawValue);
      }
      continue;
    }

    const executablePath = extractRegistryPath(rawValue);
    if (executablePath) {
      dirs.push(path.dirname(executablePath));
    }
  }
  return dirs;
}

function dedupeDirectories(dirs) {
  const seen = new Set();
  const result = [];
  for (const dir of dirs) {
    if (!dir) {
      continue;
    }
    const key = process.platform === 'win32' ? dir.toLowerCase() : dir;
    if (!seen.has(key)) {
      seen.add(key);
      result.push(dir);
    }
  }
  return result;
}

function queryWindowsRegistryAppDirs(env) {
  return Promise.all(
    UNINSTALL_REGISTRY_KEYS.map(
      (key) =>
        new Promise((resolve) => {
          execFile(
            'reg.exe',
            ['query', key, '/s', '/f', 'Qoder'],
            { timeout: 3000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
            (_error, stdout) => {
              resolve(stdout ? extractRegistryCandidateDirs(stdout, env) : []);
            },
          );
        }),
    ),
  ).then((groups) => dedupeDirectories(groups.flat()));
}

async function getWindowsRegistryAppDirs(env) {
  if (registryAppDirsCache !== undefined) {
    return registryAppDirsCache;
  }
  if (!registryAppDirsPromise) {
    registryAppDirsPromise = queryWindowsRegistryAppDirs(env)
      .then((dirs) => {
        registryAppDirsCache = dirs;
        return dirs;
      })
      .finally(() => {
        registryAppDirsPromise = undefined;
      });
  }
  return registryAppDirsPromise;
}

/**
 * @param {QoderDesktopDiscoveryOptions} [options]
 * @returns {Promise<QoderDesktopDiscoveryResult | undefined>}
 */
export async function discoverQoderDesktopRuntime(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const homeDir = options.homeDir ?? os.homedir();

  // a) Direct worker runtime overrides.
  for (const key of ['QODER_DESKTOP_RUNTIME', 'QODER_WORKER_RUNTIME']) {
    const value = getEnv(env, key);
    if (!value) {
      continue;
    }
    const runtimePath = expandHome(value, homeDir);
    if (isExistingFile(runtimePath)) {
      const edition = resolveEditionForRuntime(runtimePath, env);
      return buildDiscoveryResult(runtimePath, edition, key, env, homeDir);
    }
  }

  // b) App directory overrides.
  for (const key of ['QODER_DESKTOP_DIR', 'QODER_CN_DIR', 'QODER_APP_PATH']) {
    const value = getEnv(env, key);
    if (!value) {
      continue;
    }
    const appDir = expandHome(value, homeDir);
    const found = resolveQoderDesktopRuntimeFromAppDir(
      appDir,
      key === 'QODER_CN_DIR' ? 'cn' : undefined,
    );
    if (found) {
      return buildDiscoveryResult(found.runtimePath, found.edition, key, env, homeDir);
    }
  }

  // c) Walk up from the configured node runtime (often nested in resources/).
  const nodeRuntime = getEnv(env, 'QODER_NODE_RUNTIME');
  if (nodeRuntime) {
    let current = path.dirname(expandHome(nodeRuntime, homeDir));
    for (let level = 0; level < 6; level += 1) {
      const found = resolveQoderDesktopRuntimeFromAppDir(current);
      if (found) {
        return buildDiscoveryResult(
          found.runtimePath,
          found.edition,
          'QODER_NODE_RUNTIME',
          env,
          homeDir,
        );
      }
      const parent = path.dirname(current);
      if (parent === current) {
        break;
      }
      current = parent;
    }
  }

  // d) Platform standard install locations.
  for (const appDir of dedupeDirectories(standardAppDirs(platform, env, homeDir))) {
    const found = resolveQoderDesktopRuntimeFromAppDir(appDir);
    if (found) {
      return buildDiscoveryResult(found.runtimePath, found.edition, 'standard-install', env, homeDir);
    }
  }

  // e) Windows Uninstall registry (cached so reg.exe runs at most once).
  if (!options.skipRegistry) {
    const registryDirs = options.registryAppDirs
      ? options.registryAppDirs
      : platform === 'win32'
        ? await getWindowsRegistryAppDirs(env)
        : [];
    for (const appDir of dedupeDirectories(registryDirs)) {
      const found = resolveQoderDesktopRuntimeFromAppDir(appDir);
      if (found) {
        return buildDiscoveryResult(found.runtimePath, found.edition, 'registry', env, homeDir);
      }
    }
  }

  return undefined;
}
