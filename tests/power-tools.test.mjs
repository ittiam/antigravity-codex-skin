import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const BRIDGE_SRC = readFileSync(join(HERE, '..', 'skin', 'native-bridge.js'), 'utf8');
const POWER_SRC = readFileSync(join(HERE, '..', 'skin', 'power-tools.js'), 'utf8');
const CSS_SRC = readFileSync(join(HERE, '..', 'skin', 'power-tools.css'), 'utf8');
const SKIN_SRC = readFileSync(join(HERE, '..', 'skin', 'skin.css'), 'utf8');
const SETTINGS_SRC = readFileSync(join(HERE, '..', 'skin', 'settings.css'), 'utf8');
const PLUGIN_SRC = readFileSync(join(HERE, '..', 'skin', 'plugin.css'), 'utf8');
const DAEMON_SRC = readFileSync(join(HERE, '..', 'daemon', 'forest-skin.mjs'), 'utf8');

function loadBridge() {
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  const fakeWindow = {
    navigator: { language: 'zh-CN' },
    location: { pathname: '/c/abc', assign() {} },
    setTimeout,
    clearTimeout
  };
  globalThis.window = fakeWindow;
  globalThis.document = undefined;
  const ctx = { __agForestPowerToolsExposeForTest: true };
  new Function('ctx', BRIDGE_SRC)(ctx);
  return {
    api: ctx.__agForestNativeBridgeExports,
    restore() {
      globalThis.window = previousWindow;
      globalThis.document = previousDocument;
    }
  };
}

function createElementStub() {
  const node = {
    className: '',
    dataset: {},
    isConnected: false,
    textContent: '',
    innerHTML: '',
    children: [],
    parentElement: null,
    firstElementChild: null,
    lastElementChild: null,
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
    append() {},
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    insertBefore(child) {
      this.children.push(child);
      return child;
    },
    remove() {},
    closest() {
      return null;
    },
    focus() {},
    scrollIntoView() {}
  };
  return node;
}

function loadPowerTools(storage = new Map()) {
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  const previousMutation = globalThis.MutationObserver;
  const previousLocation = globalThis.location;
  const previousSetInterval = globalThis.setInterval;
  const previousClearInterval = globalThis.clearInterval;
  const body = createElementStub();
  const doc = {
    body,
    documentElement: { lang: 'zh-CN' },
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
      currentConversationId() {
        return '';
      },
      getService() {
        return null;
      },
      getComposer() {
        return {};
      },
      getUserMessage() {
        return null;
      },
      findProvider() {
        return null;
      },
      applyEditorSnapshot() {},
      snapshotEditorState() {
        return {};
      },
      fork: async () => ({}),
      renameForkedConversation: async () => '',
      navigateToConversation: async () => {},
      getStepIndex() {
        return -1;
      },
      extractEditorText() {
        return '';
      },
      replaceText(items) {
        return items;
      },
      hydrateMedia() {
        return [];
      }
    },
    addEventListener() {},
    removeEventListener() {},
    setTimeout,
    clearTimeout,
    setInterval() {
      return 1;
    },
    clearInterval() {}
  };
  globalThis.window = fakeWindow;
  globalThis.document = doc;
  globalThis.location = fakeWindow.location;
  globalThis.MutationObserver = class {
    observe() {}
    disconnect() {}
  };
  globalThis.setInterval = () => 1;
  globalThis.clearInterval = () => {};
  const ctx = { __agForestPowerToolsExposeForTest: true };
  new Function('ctx', POWER_SRC)(ctx);
  return {
    api: ctx.__agForestPowerToolsExports,
    storage,
    restore() {
      globalThis.window.__agForestPowerToolsTeardown?.();
      globalThis.window = previousWindow;
      globalThis.document = previousDocument;
      globalThis.MutationObserver = previousMutation;
      globalThis.location = previousLocation;
      globalThis.setInterval = previousSetInterval;
      globalThis.clearInterval = previousClearInterval;
    }
  };
}

test('power-tools CSS is balanced and exposes both forest-skin surfaces', () => {
  let depth = 0;
  for (const character of CSS_SRC) {
    if (character === '{') depth++;
    else if (character === '}') depth--;
    assert.ok(depth >= 0, 'unmatched closing brace');
  }
  assert.equal(depth, 0);
  assert.match(CSS_SRC, /\.ag-pt-inline-edit-host/);
  assert.match(CSS_SRC, /\.ag-pt-edit-banner/);
  assert.match(CSS_SRC, /\.ag-pt-response-action/);
  assert.match(CSS_SRC, /\.ag-pt-switch/);
  assert.match(CSS_SRC, /var\(--ag-sb-accent/);
});

test('native fork menu item keeps icon and label in one leading group', () => {
  assert.ok(
    POWER_SRC.includes(
      '<span class="flex items-center gap-1.5 min-w-0 flex-1 truncate">${FORK_SVG}<span>${copy().forkSession}</span></span>'
    )
  );
});

test('response toolbar gets a scroll-to-user button that targets the preceding prompt', () => {
  assert.match(POWER_SRC, /scrollToUser: '滚动到用户消息'/);
  assert.match(POWER_SRC, /scrollToUser: 'Scroll to user message'/);
  assert.match(POWER_SRC, /data-ag-pt-scroll-user/);
  assert.match(POWER_SRC, /const SCROLL_TOOLTIP_ID = 'ag-pt-scroll-user-tooltip'/);
  assert.match(POWER_SRC, /function findTooltipRegistrar/);
  assert.match(POWER_SRC, /button\.setAttribute\('data-tooltip-id', SCROLL_TOOLTIP_ID\)/);
  assert.match(POWER_SRC, /button\.removeAttribute\('title'\)/);
  assert.match(POWER_SRC, /\[data-testid="cascade-system-message-toolbar"\]/);
  assert.match(POWER_SRC, /compareDocumentPosition\(element\) & 4/);
  assert.match(
    POWER_SRC,
    /scrollIntoView\?\.\(\{ behavior: reduceMotion \? 'auto' : 'smooth', block: 'start' \}\)/
  );
  assert.match(POWER_SRC, /copyButton\.parentNode\?\.insertBefore\(button, copyButton\.nextSibling\)/);
  assert.match(
    POWER_SRC,
    /scrollToUserButtons: document\.querySelectorAll\('\[data-ag-pt-scroll-user\]'\)\.length/
  );
});

test('edit banner and review chip use theme surfaces instead of fixed gray', () => {
  assert.match(CSS_SRC, /\.ag-pt-edit-banner[\s\S]*?background: var\(--ag-composer-card-bg/);
  assert.match(CSS_SRC, /\.ag-pt-edit-banner[\s\S]*?border: 1px solid var\(--ag-seal-chat-border/);
  assert.match(
    SKIN_SRC,
    /\[aria-label="Review header"\] :is\(\.flex\.h-6\.bg-border, \.flex\.h-6\.bg-border > \.bg-border\) \{\s*background-color: var\(--secondary\) !important;/
  );
});

test('settings switches reuse the sidebar switch component', () => {
  assert.match(POWER_SRC, /toggle\.setAttribute\('data-ag-sb-switch', `pt-\$\{key\}`\)/);
  assert.match(POWER_SRC, /<span class="ag-sb-switch-thumb"><\/span>/);
  assert.doesNotMatch(CSS_SRC, /\.ag-pt-switch-thumb/);
});

test('settings sync skips unchanged aria-checked writes', () => {
  const env = loadPowerTools();
  try {
    const writes = [];
    const toggles = {
      '[data-ag-pt-setting-switch="branch"]': {
        getAttribute() {
          return 'true';
        },
        setAttribute(name, value) {
          writes.push([name, value]);
        }
      },
      '[data-ag-pt-setting-switch="edit"]': {
        getAttribute() {
          return 'true';
        },
        setAttribute(name, value) {
          writes.push([name, value]);
        }
      }
    };
    globalThis.document.querySelector = (selector) => toggles[selector] || null;

    env.api.syncSettingsRows();

    assert.deepEqual(writes, []);
  } finally {
    env.restore();
  }
});

test('settings backdrop avoids fullscreen backdrop blur', () => {
  assert.doesNotMatch(
    SETTINGS_SRC,
    /html\[data-ag-skin\] \.settings-modal-backdrop\s*\{[^}]*backdrop-filter/s
  );
  assert.match(
    SETTINGS_SRC,
    /html\[data-ag-skin\] \.settings-modal-backdrop\s*\{[^}]*background-color:/s
  );
});

test('daemon separates settings and plugin iframe styles', () => {
  assert.match(DAEMON_SRC, /SETTINGS_CSS_PATH/);
  assert.match(DAEMON_SRC, /PLUGIN_CSS_PATH/);
  assert.match(DAEMON_SRC, /this\.base\.settingsCss/);
  assert.match(DAEMON_SRC, /this\.base\.pluginCss/);
  assert.match(SETTINGS_SRC, /\.settings-modal-backdrop/);
  assert.match(SETTINGS_SRC, /#ag-settings-pane/);
  assert.doesNotMatch(SKIN_SRC, /\.settings-modal-backdrop/);
  assert.doesNotMatch(SKIN_SRC, /#ag-settings-pane/);
  assert.match(PLUGIN_SRC, /--sw-bg: #F4F7F2/);
  assert.doesNotMatch(PLUGIN_SRC, /\.agy-dialog|#ag-settings-pane/);
  assert.ok(PLUGIN_SRC.length * 10 < SKIN_SRC.length);
});

test('composer error card and turn metrics tooltip follow theme surfaces', () => {
  assert.match(
    SKIN_SRC,
    /:is\(\s*\[data-testid="input-box-notification-card"\]\.bg-card,\s*\[data-testid="agent-input-box"\] > \[class\*="hidden-if-empty"\] > \.bg-card,\s*\.agy-toast/
  );
  assert.equal(
    (SKIN_SRC.match(/\[data-testid="agent-input-box"\] > \[class\*="hidden-if-empty"\] > \.bg-card/g) || []).length,
    2
  );
  assert.match(SKIN_SRC, /#ag-turn-metrics-tooltip \{[\s\S]{0,320}?--ag-tmt-bg: var\(--sidebar/);
  assert.match(SKIN_SRC, /#ag-turn-metrics-tooltip \{[\s\S]{0,320}?--ag-tmt-border: var\(--sidebar-border/);
});

test('terminal font applies the Maple Mono stack at 13px', () => {
  const env = loadPowerTools();
  try {
    assert.equal(env.api.TERMINAL_FONT_SIZE, 13);
    assert.equal(
      env.api.TERMINAL_FONT_FAMILY,
      "'Maple Mono NF CN', 'Maple Mono NF', 'Maple Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    );
    assert.match(POWER_SRC, /terminal\.options\.fontFamily = TERMINAL_FONT_FAMILY/);
    assert.match(POWER_SRC, /terminal\.options\.fontSize = TERMINAL_FONT_SIZE/);
    assert.match(SKIN_SRC, /html\[data-ag-skin\] \.xterm[\s\S]{0,240}?--font-mono: 'Maple Mono NF CN'/);
    assert.match(SKIN_SRC, /html\[data-ag-skin\] \.xterm :is\([\s\S]{0,200}?\.xterm-rows[\s\S]{0,200}?font-size: 13px !important/);
  } finally {
    env.restore();
  }
});

test('applyTerminalFont walks React fiber hooks and updates xterm options', () => {
  const env = loadPowerTools();
  try {
    const calls = [];
    const terminal = {
      element: null,
      rows: 24,
      options: { fontFamily: 'monospace', fontSize: 12 },
      refresh(start, end) {
        calls.push([start, end]);
      }
    };
    const xterm = {
      attributes: {},
      parentElement: {},
      getAttribute(name) {
        return this.attributes[name] ?? null;
      },
      setAttribute(name, value) {
        this.attributes[name] = String(value);
      }
    };
    terminal.element = xterm;
    xterm.parentElement['__reactFiber$test'] = {
      memoizedState: { memoizedState: { session: { terminal } }, next: null },
      return: null
    };
    env.api.applyTerminalFont(xterm);
    assert.equal(terminal.options.fontFamily, env.api.TERMINAL_FONT_FAMILY);
    assert.equal(terminal.options.fontSize, 13);
    assert.deepEqual(calls, [[0, 23]]);
    assert.equal(xterm.attributes['data-ag-terminal-font'], '1');
    terminal.options.fontSize = 99;
    env.api.applyTerminalFont(xterm);
    assert.equal(terminal.options.fontSize, 99);
  } finally {
    env.restore();
  }
});

test('hidden 2px listboxes do not block edit shortcuts', () => {
  const env = loadPowerTools();
  const originalQuerySelectorAll = globalThis.document.querySelectorAll;
  try {
    const stub = (width, height, visible = true) => ({
      isConnected: true,
      checkVisibility: () => visible,
      getBoundingClientRect: () => ({ width, height })
    });
    globalThis.document.querySelectorAll = () => [stub(2, 2), stub(2, 2)];
    assert.equal(env.api.hasOpenPopup(), false);
    globalThis.document.querySelectorAll = () => [stub(2, 2), stub(160, 48)];
    assert.equal(env.api.hasOpenPopup(), true);
    globalThis.document.querySelectorAll = () => [stub(160, 48, false)];
    assert.equal(env.api.hasOpenPopup(), false);
  } finally {
    globalThis.document.querySelectorAll = originalQuerySelectorAll;
    env.restore();
  }
});

test('daemon loads power tools only through the main-page payload', () => {
  assert.match(DAEMON_SRC, /POWER_CSS_PATH/);
  assert.match(DAEMON_SRC, /NATIVE_BRIDGE_PATH/);
  assert.match(DAEMON_SRC, /POWER_JS_PATH/);
  assert.match(DAEMON_SRC, /window\.__agForestPowerTools/);
  assert.match(DAEMON_SRC, /this\.base\.nativeBridgeJs/);
});

test('branch titles keep a stable numeric suffix and skip taken names', () => {
  const env = loadBridge();
  try {
    const { nextBranchTitle } = env.api;
    assert.equal(nextBranchTitle('接口梳理', []), '接口梳理 (1)');
    assert.equal(nextBranchTitle('接口梳理 (1)', ['接口梳理 (1)', '接口梳理 (2)']), '接口梳理 (3)');
    assert.equal(nextBranchTitle('', ['分支会话 (1)']), '分支会话 (2)');
  } finally {
    env.restore();
  }
});

test('replaceText keeps non-text items and replaces only the first text chunk', () => {
  const env = loadBridge();
  try {
    const { replaceText } = env.api;
    const scope = { chunk: { case: 'contextScope', value: 'file:///a.ts' } };
    const items = [scope, { chunk: { case: 'text', value: 'old' } }, { chunk: { case: 'text', value: 'tail' } }];
    assert.deepEqual(replaceText(items, 'new'), [
      scope,
      { chunk: { case: 'text', value: 'new' } }
    ]);
    assert.deepEqual(replaceText([scope], 'new'), [{ chunk: { case: 'text', value: 'new' } }, scope]);
  } finally {
    env.restore();
  }
});

test('forkPoint finds the step immediately before the next user input', async () => {
  const env = loadBridge();
  try {
    const { forkPoint, getStepIndex } = env.api;
    assert.equal(getStepIndex({ sourceTrajectoryStepInfo: { stepIndex: 12 } }), 12);
    const service = {
      getCascadeTrajectory: async () => ({
        trajectory: {
          steps: [
            { metadata: { sourceTrajectoryStepInfo: { stepIndex: 8 } }, step: { case: 'assistant' } },
            { metadata: { sourceTrajectoryStepInfo: { stepIndex: 20 } }, step: { case: 'userInput' } }
          ]
        }
      })
    };
    assert.equal(await forkPoint('abc', 10, service), 19);
  } finally {
    env.restore();
  }
});

test('Lexical JSON extraction preserves paragraph boundaries', () => {
  const env = loadBridge();
  try {
    const { extractTextFromJson } = env.api;
    const json = {
      root: {
        type: 'root',
        children: [
          { type: 'paragraph', children: [{ type: 'text', text: '第一段' }] },
          { type: 'paragraph', children: [{ type: 'text', text: '第二段' }] }
        ]
      }
    };
    assert.equal(extractTextFromJson(json), '第一段\n第二段');
  } finally {
    env.restore();
  }
});

test('preferences default on, persist independently and honor explicit false', () => {
  const env = loadPowerTools();
  const { api } = env;
  try {
    assert.deepEqual(api.getPrefs(), { branch: true, edit: true, gitBar: true });
    api.setPrefs({ edit: false });
    assert.deepEqual(api.getPrefs(), { branch: true, edit: false, gitBar: true });
    const saved = JSON.parse([...env.storage.values()][0]);
    assert.deepEqual(saved, { branch: true, edit: false, gitBar: true });
    assert.deepEqual(api.normalizePrefs({ branch: 0, edit: 'yes' }), { branch: false, edit: true, gitBar: true });
  } finally {
    env.restore();
  }
});

test('edit busy detection follows host status and terminal reasons', () => {
  const env = loadBridge();
  try {
    const { inspectChildStatus } = env.api;
    assert.equal(inspectChildStatus({ status: 2 })?.active, true);
    assert.equal(inspectChildStatus({ status: 3 })?.stopping, true);
    assert.equal(inspectChildStatus({ status: 1, notFullyIdle: true, terminationReason: 0 })?.active, true);
    assert.equal(inspectChildStatus({ status: 1, terminationReason: 2 })?.active, false);
    assert.equal(inspectChildStatus({ status: 6 })?.active ?? false, false);
    assert.equal(inspectChildStatus({ status: 2, killed: true })?.active, false);
    assert.match(POWER_SRC, /function reportEditFeedback/);
    assert.match(POWER_SRC, /composerRecoveries/);
    assert.match(POWER_SRC, /editSubmissions/);
    assert.match(POWER_SRC, /data-ag-pt-edit-status/);
    assert.match(CSS_SRC, /\.ag-pt-edit-status/);
  } finally {
    env.restore();
  }
});

test('account switcher wires user card to daemon accounts RPC', () => {
  assert.match(POWER_SRC, /toggleAccountsPopover/);
  assert.match(POWER_SRC, /accounts\.syncActive/);
  assert.match(POWER_SRC, /accounts\.prepareAdd/);
  assert.match(POWER_SRC, /accounts\.completeAdd/);
  assert.match(POWER_SRC, /PENDING_ADD_KEY/);
  assert.match(CSS_SRC, /\.ag-pt-acct-avatar/);
  assert.match(CSS_SRC, /\.ag-pt-acct-footer/);
});
