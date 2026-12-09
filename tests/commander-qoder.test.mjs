// 移植自上游 tests/qoder-discovery.test.ts（1:1 等价改写：vitest → node:test）。
// 偏差：上游该文件还覆盖 presets.js（BUILTIN_AGENT_PRESETS / detectCommand / resolveSpawnSpec），
// 该模块不在本切片文件清单内，相关用例归属 presets 切片的测试，此处未移植。
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearQoderDiscoveryCache,
  discoverQoderDesktopRuntime,
  inferQoderEditionFromRuntimePath,
  isQoderCliCommand,
  isQoderDesktopCommand,
  resolveDefaultQoderConfigDir,
  resolveQoderDesktopRuntimeFromAppDir,
} from '../daemon/commander/qoder.mjs';

const CN_RUNTIME_REL =
  'resources/app.asar.unpacked/node_modules/@qoder-ai/qoder-cn-agent-sdk/dist/_worker/qoder-worker-runtime.obf.mjs';
const GLOBAL_RUNTIME_REL =
  'resources/app.asar.unpacked/node_modules/@qoder-ai/qoder-agent-sdk/dist/_worker/qoder-worker-runtime.obf.mjs';
const CN_MAC_RUNTIME_REL =
  'Contents/Resources/app.asar.unpacked/node_modules/@qoder-ai/qoder-cn-agent-sdk/dist/_worker/qoder-worker-runtime.obf.mjs';
const GLOBAL_MAC_RUNTIME_REL =
  'Contents/Resources/app.asar.unpacked/node_modules/@qoder-ai/qoder-agent-sdk/dist/_worker/qoder-worker-runtime.obf.mjs';

const tempRoots = [];
const savedEnv = new Map();

function tempDir(prefix) {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

function writeRuntime(appDir, relativePath) {
  const runtimePath = path.join(appDir, relativePath);
  mkdirSync(path.dirname(runtimePath), { recursive: true });
  writeFileSync(runtimePath, '// mock qoder worker runtime\n', 'utf8');
  return runtimePath;
}

function setEnv(key, value) {
  if (!savedEnv.has(key)) {
    savedEnv.set(key, process.env[key]);
  }
  process.env[key] = value;
}

test.afterEach(() => {
  for (const dir of tempRoots.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
  for (const [key, value] of savedEnv) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  savedEnv.clear();
  clearQoderDiscoveryCache();
});

test('recognizes desktop and CLI command names case-insensitively', () => {
  assert.equal(isQoderDesktopCommand('qoder-desktop'), true);
  assert.equal(isQoderDesktopCommand('Qoder-CN-Desktop'), true);
  assert.equal(isQoderDesktopCommand('qodercli'), false);

  assert.equal(isQoderCliCommand('qodercli'), true);
  assert.equal(isQoderCliCommand('QoderCLI.CMD'), true);
  assert.equal(isQoderCliCommand('qoderclicn.exe'), true);
  assert.equal(isQoderCliCommand('qoder-desktop'), false);
});

test('infers the edition from runtime paths', () => {
  assert.equal(inferQoderEditionFromRuntimePath(CN_RUNTIME_REL), 'cn');
  assert.equal(inferQoderEditionFromRuntimePath('C:\\Qoder CN\\qoderclicn.exe'), 'cn');
  assert.equal(inferQoderEditionFromRuntimePath(GLOBAL_RUNTIME_REL), 'global');
  assert.equal(inferQoderEditionFromRuntimePath('C:\\Qoder\\qodercli.exe'), 'global');
  assert.equal(inferQoderEditionFromRuntimePath('/tmp/some-runtime.mjs'), undefined);
});

test('resolveQoderDesktopRuntimeFromAppDir: finds CN and Global Windows layouts', () => {
  const cnDir = tempDir('qoder-cn-win-');
  const cnRuntime = writeRuntime(cnDir, CN_RUNTIME_REL);
  assert.deepEqual(resolveQoderDesktopRuntimeFromAppDir(cnDir), {
    runtimePath: cnRuntime,
    edition: 'cn',
  });

  const globalDir = tempDir('qoder-global-win-');
  const globalRuntime = writeRuntime(globalDir, GLOBAL_RUNTIME_REL);
  assert.deepEqual(resolveQoderDesktopRuntimeFromAppDir(globalDir), {
    runtimePath: globalRuntime,
    edition: 'global',
  });
});

test('resolveQoderDesktopRuntimeFromAppDir: finds macOS Contents/Resources layouts and honors the preferred edition', () => {
  const appDir = tempDir('qoder-mac-');
  const cnRuntime = writeRuntime(appDir, CN_MAC_RUNTIME_REL);
  const globalRuntime = writeRuntime(appDir, GLOBAL_MAC_RUNTIME_REL);

  assert.deepEqual(resolveQoderDesktopRuntimeFromAppDir(appDir, 'cn'), {
    runtimePath: cnRuntime,
    edition: 'cn',
  });
  assert.deepEqual(resolveQoderDesktopRuntimeFromAppDir(appDir, 'global'), {
    runtimePath: globalRuntime,
    edition: 'global',
  });
});

test('resolveQoderDesktopRuntimeFromAppDir: returns undefined when the bundle has no worker runtime', () => {
  assert.equal(resolveQoderDesktopRuntimeFromAppDir(tempDir('qoder-empty-')), undefined);
});

test('discoverQoderDesktopRuntime: uses direct runtime env overrides and resolves the config directory', async () => {
  const appDir = tempDir('qoder-env-runtime-');
  const runtimePath = writeRuntime(appDir, CN_RUNTIME_REL);
  const configDir = path.join(tempDir('qoder-config-'), '.qoder-cn');

  const found = await discoverQoderDesktopRuntime({
    env: {
      QODER_DESKTOP_RUNTIME: runtimePath,
      QODERCN_CONFIG_DIR: configDir,
    },
    platform: 'linux',
    homeDir: appDir,
    skipRegistry: true,
  });

  assert.deepEqual(found, {
    runtimePath,
    edition: 'cn',
    configDir,
    source: 'QODER_DESKTOP_RUNTIME',
  });
});

test('discoverQoderDesktopRuntime: uses app directory env overrides and injected registry app dirs', async () => {
  const appDir = tempDir('qoder-app-env-');
  const runtimePath = writeRuntime(appDir, GLOBAL_RUNTIME_REL);

  const fromEnv = await discoverQoderDesktopRuntime({
    env: { QODER_DESKTOP_DIR: appDir },
    platform: 'linux',
    homeDir: tempDir('qoder-home-'),
    skipRegistry: true,
  });
  assert.equal(fromEnv?.runtimePath, runtimePath);
  assert.equal(fromEnv?.edition, 'global');
  assert.equal(fromEnv?.source, 'QODER_DESKTOP_DIR');

  clearQoderDiscoveryCache();
  const fromRegistry = await discoverQoderDesktopRuntime({
    env: {},
    platform: 'linux',
    homeDir: tempDir('qoder-home-'),
    registryAppDirs: [appDir],
  });
  assert.equal(fromRegistry?.runtimePath, runtimePath);
  assert.equal(fromRegistry?.source, 'registry');
});

test('discoverQoderDesktopRuntime: finds runtimes in platform standard install directories', async () => {
  const localAppData = tempDir('qoder-localappdata-');
  const appDir = path.join(localAppData, 'Programs', 'Qoder CN');
  const runtimePath = writeRuntime(appDir, CN_RUNTIME_REL);

  const found = await discoverQoderDesktopRuntime({
    env: {
      LOCALAPPDATA: localAppData,
      PROGRAMFILES: path.join(localAppData, 'Program Files'),
    },
    platform: 'win32',
    homeDir: tempDir('qoder-home-'),
    skipRegistry: true,
  });

  assert.equal(found?.runtimePath, runtimePath);
  assert.equal(found?.edition, 'cn');
  assert.equal(found?.source, 'standard-install');
});

test('discoverQoderDesktopRuntime: walks up from QODER_NODE_RUNTIME to find the desktop app bundle', async () => {
  const appDir = tempDir('qoder-node-runtime-');
  const runtimePath = writeRuntime(appDir, CN_RUNTIME_REL);
  const nodeRuntime = path.join(appDir, 'resources', 'bin', 'node.exe');

  const found = await discoverQoderDesktopRuntime({
    env: { QODER_NODE_RUNTIME: nodeRuntime },
    platform: 'linux',
    homeDir: tempDir('qoder-home-'),
    skipRegistry: true,
  });

  assert.equal(found?.runtimePath, runtimePath);
  assert.equal(found?.source, 'QODER_NODE_RUNTIME');
});

test('resolveDefaultQoderConfigDir: follows CN and Global config directory priorities', () => {
  const homeDir = tempDir('qoder-home-');
  assert.equal(
    resolveDefaultQoderConfigDir(
      'cn',
      {
        QODERCN_CONFIG_DIR: path.join(homeDir, 'cn-config'),
        QODER_CONFIG_DIR: path.join(homeDir, 'shared-config'),
      },
      homeDir,
    ),
    path.join(homeDir, 'cn-config'),
  );

  assert.equal(
    resolveDefaultQoderConfigDir(
      'cn',
      {
        QODERCN_CLI_HOME: path.join(homeDir, 'cn-cli-home'),
        QODERCN_CONFIG_DIR_NAME: 'profiles',
      },
      homeDir,
    ),
    path.join(homeDir, 'cn-cli-home', 'profiles'),
  );

  assert.equal(
    resolveDefaultQoderConfigDir('global', { QODER_CONFIG_DIR: path.join(homeDir, 'global') }, homeDir),
    path.join(homeDir, 'global'),
  );

  assert.equal(
    resolveDefaultQoderConfigDir(
      'global',
      {
        QODER_CLI_HOME: path.join(homeDir, 'cli-home'),
        QODER_CONFIG_DIR_NAME: '.qoder',
      },
      homeDir,
    ),
    path.join(homeDir, 'cli-home', '.qoder'),
  );

  assert.equal(
    resolveDefaultQoderConfigDir('cn', { QODERCN_CONFIG_DIR_NAME: 'custom-cn' }, homeDir),
    path.join(homeDir, 'custom-cn'),
  );
  assert.equal(
    resolveDefaultQoderConfigDir('global', { QODER_CONFIG_DIR_NAME: 'custom-global' }, homeDir),
    path.join(homeDir, 'custom-global'),
  );
  assert.equal(resolveDefaultQoderConfigDir('global', {}, homeDir), undefined);
});
