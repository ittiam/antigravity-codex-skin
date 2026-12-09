import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const INPUT_SRC = readFileSync(join(HERE, '..', 'skin', 'input-tools.js'), 'utf8');
const CSS_SRC = readFileSync(join(HERE, '..', 'skin', 'power-tools.css'), 'utf8');
const DAEMON_SRC = readFileSync(join(HERE, '..', 'daemon', 'forest-skin.mjs'), 'utf8');

function createElementStub() {
  return {
    className: '',
    dataset: {},
    isConnected: true,
    textContent: '',
    innerHTML: '',
    children: [],
    parentElement: null,
    firstElementChild: null,
    lastElementChild: null,
    style: {},
    setAttribute() {},
    removeAttribute() {},
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    addEventListener() {},
    removeEventListener() {},
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    append() {},
    remove() {},
    closest() {
      return null;
    },
    focus() {},
    scrollIntoView() {}
  };
}

function loadInputTools(storage = new Map()) {
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  const previousLocation = globalThis.location;
  const body = createElementStub();
  const doc = {
    body,
    documentElement: { lang: 'zh-CN', getAttribute() { return ''; } },
    defaultView: null,
    getElementById() {
      return null;
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    addEventListener() {},
    removeEventListener() {}
  };
  const fakeWindow = {
    navigator: { language: 'zh-CN' },
    location: { pathname: '/' },
    localStorage: {
      getItem(key) {
        return storage.has(key) ? storage.get(key) : null;
      },
      setItem(key, value) {
        storage.set(key, String(value));
      }
    },
    __agForestNativeBridge: {
      normalizeFolderUri(value) {
        return String(value || '').replace(/\\/g, '/');
      },
      localPathToFileUri(value) {
        return `file:///${String(value || '').replace(/\\/g, '/')}`;
      },
      getComposer() {
        return null;
      },
      canAttachMention() {
        return false;
      },
      composerSupportsTextAttach() {
        return false;
      }
    },
    addEventListener() {},
    removeEventListener() {},
    setTimeout,
    clearTimeout
  };
  globalThis.window = fakeWindow;
  globalThis.document = doc;
  globalThis.location = fakeWindow.location;
  const ctx = { __agForestPowerToolsExposeForTest: true };
  new Function('ctx', INPUT_SRC)(ctx);
  return {
    api: ctx.__agForestInputToolsExports,
    storage,
    restore() {
      globalThis.window.__agForestInputToolsTeardown?.();
      globalThis.window = previousWindow;
      globalThis.document = previousDocument;
      globalThis.location = previousLocation;
    }
  };
}

test('input preferences default on, persist independently and honor explicit false', () => {
  const env = loadInputTools();
  try {
    assert.deepEqual(env.api.getPrefs(), {
      defaultOpenApp: 'default',
      paste: true,
      oversizedDrop: true,
      folderDrop: true,
      fileMenu: true,
      sshPaste: true
    });
    env.api.setPrefs({ paste: false, sshPaste: false });
    assert.deepEqual(env.api.getPrefs(), {
      defaultOpenApp: 'default',
      paste: false,
      oversizedDrop: true,
      folderDrop: true,
      fileMenu: true,
      sshPaste: false
    });
    assert.deepEqual(JSON.parse([...env.storage.values()][0]), {
      defaultOpenApp: 'default',
      paste: false,
      oversizedDrop: true,
      folderDrop: true,
      fileMenu: true,
      sshPaste: false
    });
    assert.deepEqual(env.api.normalizePrefs({ paste: 0, oversizedDrop: 'yes' }), {
      defaultOpenApp: 'default',
      paste: false,
      oversizedDrop: true,
      folderDrop: true,
      fileMenu: true,
      sshPaste: true
    });
  } finally {
    env.restore();
  }
});

test('SSH paste extracts only destination and rejects conflicting ports', () => {
  const env = loadInputTools();
  try {
    const { sshCommandDestination } = env.api;
    assert.equal(sshCommandDestination('ssh -p 2222 user@example.com'), 'user@example.com:2222');
    assert.equal(sshCommandDestination('ssh user@example.com'), 'user@example.com');
    assert.equal(sshCommandDestination('ssh -p 22 user@example.com:2200'), '');
    assert.equal(sshCommandDestination('ssh -p 70000 user@example.com'), '');
    assert.equal(sshCommandDestination('ssh'), '');
    assert.equal(sshCommandDestination('echo hi'), null);
    assert.equal(sshCommandDestination('  ssh\tuser@host\nwhoami'), 'user@host');
  } finally {
    env.restore();
  }
});

test('dropped files split into oversized references, passthrough files and unresolved items', () => {
  const env = loadInputTools();
  try {
    const { partitionDroppedFiles } = env.api;
    const small = { name: 'small.txt', size: 10, path: 'C:\\tmp\\small.txt' };
    const big = { name: 'big.bin', size: 25 * 1024 * 1024, path: 'C:\\tmp\\big.bin' };
    const loose = { name: 'loose.bin', size: 25 * 1024 * 1024 };
    const folder = { name: 'folder', size: 0 };
    const dataTransfer = {
      files: [small, big, loose, folder],
      items: [
        { kind: 'file', getAsFile: () => small, webkitGetAsEntry: () => ({ isFile: true }) },
        { kind: 'file', getAsFile: () => big, webkitGetAsEntry: () => ({ isFile: true }) },
        { kind: 'file', getAsFile: () => loose, webkitGetAsEntry: () => ({ isFile: true }) },
        { kind: 'file', getAsFile: () => folder, webkitGetAsEntry: () => ({ isDirectory: true }) }
      ]
    };
    const result = partitionDroppedFiles(dataTransfer, {
      getPathForFile: (file) => file.path || '',
      maxBytes: 20 * 1024 * 1024
    });
    assert.equal(result.oversizedRefs.length, 1);
    assert.equal(result.oversizedRefs[0].name, 'big.bin');
    assert.equal(result.normalFiles.length, 2);
    assert.equal(result.unresolvedOversized.length, 1);
    assert.equal(result.passthroughFiles.length, 3);
  } finally {
    env.restore();
  }
});

test('large non-media files pass through when the host can read local paths', () => {
  const env = loadInputTools();
  try {
    const { partitionDroppedFiles, isComposerMediaFile } = env.api;
    assert.equal(isComposerMediaFile({ name: 'clip.MP4', type: '' }), true);
    assert.equal(isComposerMediaFile({ name: 'report.zip', type: 'application/zip' }), false);
    const largeZip = { name: 'bundle.zip', size: 30 * 1024 * 1024, path: 'C:\\tmp\\bundle.zip' };
    const largePng = { name: 'shot.png', size: 30 * 1024 * 1024, path: 'C:\\tmp\\shot.png' };
    const transfer = {
      files: [largeZip, largePng],
      items: [
        { kind: 'file', getAsFile: () => largeZip, webkitGetAsEntry: () => ({ isFile: true }) },
        { kind: 'file', getAsFile: () => largePng, webkitGetAsEntry: () => ({ isFile: true }) }
      ]
    };
    const native = partitionDroppedFiles(transfer, {
      getPathForFile: (file) => file.path,
      nativeHandlesNonMediaOversized: true
    });
    assert.deepEqual(native.oversizedRefs.map((item) => item.name), ['shot.png']);
    assert.deepEqual(native.passthroughFiles.map((file) => file.name), ['bundle.zip']);
    const fallback = partitionDroppedFiles(transfer, { getPathForFile: (file) => file.path });
    assert.deepEqual(fallback.oversizedRefs.map((item) => item.name), ['bundle.zip', 'shot.png']);
  } finally {
    env.restore();
  }
});

test('input-tools CSS and daemon wiring are present', () => {
  assert.match(CSS_SRC, /\.ag-it-file-menu/);
  assert.match(CSS_SRC, /\.ag-it-file-submenu/);
  assert.match(CSS_SRC, /\.ag-it-sidebar-drop-overlay/);
  assert.match(CSS_SRC, /data-ag-it-project-highlight/);
  assert.match(INPUT_SRC, /function findComposerPasteTarget/);
  assert.match(INPUT_SRC, /function isComposerMediaFile/);
  assert.match(INPUT_SRC, /nativeHandlesNonMediaOversized/);
  assert.match(INPUT_SRC, /ClipboardEvent/);
  assert.match(INPUT_SRC, /composerCanReadLocalPaths/);
  assert.match(DAEMON_SRC, /INPUT_JS_PATH/);
  assert.match(DAEMON_SRC, /startFileBridge/);
  assert.match(DAEMON_SRC, /__AG_FOREST_FILE_BRIDGE__/);
  assert.match(DAEMON_SRC, /this\.base\.inputJs/);
});
