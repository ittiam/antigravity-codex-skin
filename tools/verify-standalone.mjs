/**
 * 独立皮肤运行时校验：主窗口、plugin:// iframe、刷新后自动注入。
 *
 * 用法：
 *   node tools/verify-standalone.mjs [cdpPort]
 * 未传端口时读取 %APPDATA%\Antigravity\DevToolsActivePort。
 */
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const RELOAD = argv.includes('--reload');

function resolvePort() {
  const portArg = argv.find((item) => /^\d+$/.test(item));
  if (portArg) return Number(portArg);
  const file = path.join(process.env.APPDATA || '', 'Antigravity', 'DevToolsActivePort');
  const lines = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/);
  return Number(lines[0]);
}

class Cdp {
  constructor(url) {
    this.url = url;
    this.id = 0;
    this.pending = new Map();
    this.events = new Map();
  }

  async open() {
    this.ws = new WebSocket(this.url);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP websocket open timeout')), 8000);
      this.ws.addEventListener(
        'open',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true }
      );
      this.ws.addEventListener(
        'error',
        (error) => {
          clearTimeout(timer);
          reject(error);
        },
        { once: true }
      );
    });
    this.ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id && this.pending.has(message.id)) {
        this.pending.get(message.id)(message);
        this.pending.delete(message.id);
        return;
      }
      const listeners = this.events.get(message.method);
      if (listeners) {
        for (const listener of listeners.splice(0)) listener(message.params);
      }
    });
  }

  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, 30000);
      this.pending.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  once(method) {
    return new Promise((resolve) => {
      const listeners = this.events.get(method) || [];
      listeners.push(resolve);
      this.events.set(method, listeners);
    });
  }

  async evaluate(expression) {
    const response = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (response.result?.exceptionDetails) {
      throw new Error(response.result.exceptionDetails.text || 'evaluate failed');
    }
    return response.result?.result?.value;
  }

  close() {
    this.ws.close();
  }
}

const PROBE = `(() => {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const api = window.__agForestSkin;
  return {
    url: location.href,
    title: document.title,
    os: root.getAttribute('data-ag-os'),
    skin: root.getAttribute('data-ag-skin'),
    mode: root.getAttribute('data-ag-skin-mode'),
    forcedMode: window.__AG_FOREST_SKIN_FORCED_MODE__ || null,
    styleTag: !!document.getElementById('ag-forest-skin-style'),
    foreignThemeTags: {
      codexTheme: !!document.getElementById('ag-codex-theme'),
      userCustom: !!document.getElementById('ag-user-custom-style')
    },
    codexThemeHasSkinColors: (() => {
      const node = document.getElementById('ag-codex-theme');
      return !!node && /#082614|#1D4033|ag-forest-skin/i.test(node.textContent || '');
    })(),
    preset: root.getAttribute('data-ag-preset'),
    themeMode: root.getAttribute('data-ag-theme-mode'),
    bodyBg: getComputedStyle(document.body).backgroundColor,
    background: style.getPropertyValue('--background').trim(),
    sidebar: style.getPropertyValue('--sidebar').trim(),
    titlebar: style.getPropertyValue('--ag-titlebar-bg').trim(),
    api: !!api && typeof api.get === 'function',
    state: api && typeof api.get === 'function' ? api.get() : null,
    sidebarEnhance: {
      api: !!window.__agForestSidebar && typeof window.__agForestSidebar.get === 'function',
      state: window.__agForestSidebar && typeof window.__agForestSidebar.get === 'function'
        ? window.__agForestSidebar.get()
        : null,
      bell: !!document.querySelector('[data-testid="ag-sb-recent-toggle-button"]'),
      recentMode: !!document.querySelector('#ag-sb-recent-list-wrap'),
      switches: document.querySelectorAll('[data-ag-sb-recent-switch="1"], [data-ag-sb-folder-switch="1"]').length
    },
    powerTools: {
      api: !!window.__agForestPowerTools && typeof window.__agForestPowerTools.get === 'function',
      state: window.__agForestPowerTools && typeof window.__agForestPowerTools.get === 'function'
        ? window.__agForestPowerTools.get()
        : null,
      bridge: !!window.__agForestNativeBridge && typeof window.__agForestNativeBridge.fork === 'function',
      responseActions: document.querySelectorAll('[data-ag-pt-response-actions]').length,
      editButtons: document.querySelectorAll('[data-ag-pt-edit-button]').length,
      settingRows: document.querySelectorAll('[data-ag-pt-setting-row]').length
    },
    inputTools: {
      api: !!window.__agForestInputTools && typeof window.__agForestInputTools.get === 'function',
      state: window.__agForestInputTools && typeof window.__agForestInputTools.get === 'function'
        ? window.__agForestInputTools.get()
        : null,
      bridge: !!window.__AG_FOREST_FILE_BRIDGE__?.port
    }
  };
})()`;

const AMARK_PROBE = `(() => {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  return {
    title: document.title,
    marker: root.getAttribute('data-ag-amark'),
    theme: root.getAttribute('data-theme'),
    darkClass: root.classList.contains('dark'),
    styleTag: !!document.getElementById('ag-forest-amark-style'),
    bgPrimary: style.getPropertyValue('--bg-primary').trim(),
    borderPrimary: style.getPropertyValue('--border-primary').trim(),
    editorBg: document.querySelector('.vmark-editor-stage')
      ? getComputedStyle(document.querySelector('.vmark-editor-stage')).backgroundColor
      : null,
    hasProseMirror: !!document.querySelector('.ProseMirror')
  };
})()`;

const port = resolvePort();
const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const main =
  targets.find((target) => target.type === 'page' && target.title === 'Antigravity') ||
  targets.find((target) => target.type === 'page' && target.url.startsWith('https://127.0.0.1:'));
const frame = targets.find((target) => target.type === 'iframe' && target.url.startsWith('plugin://'));

if (!main) {
  console.error(`未找到 Antigravity 主页面，CDP 端口 ${port}`);
  process.exit(1);
}

const mainCdp = new Cdp(main.webSocketDebuggerUrl);
await mainCdp.open();
const before = await mainCdp.evaluate(PROBE);
const bodyClassBefore = await mainCdp.evaluate('document.body.className');

// 直接移除其它主题插件的样式标签，确认皮肤颜色完全由本插件提供。
const standalone = await mainCdp.evaluate(`(() => {
  document.getElementById('ag-codex-theme')?.remove();
  document.getElementById('ag-user-custom-style')?.remove();
  return ${PROBE};
})()`);

// 临时切到亮色宿主 class，确认草墨石砚变量仍完整；随后 reload 恢复宿主状态。
const light = await mainCdp.evaluate(`(() => {
  const body = document.body;
  body.classList.remove('dark', 'theme-dark', 'dark-theme');
  body.classList.add('light');
  window.__agForestSkin.refresh();
  return new Promise((resolve) => setTimeout(() => resolve(${PROBE}), 2000));
})()`);

let iframe = null;
if (frame) {
  const frameCdp = new Cdp(frame.webSocketDebuggerUrl);
  await frameCdp.open();
  iframe = await frameCdp.evaluate(PROBE);
  frameCdp.close();
}

let amark = null;
for (const target of targets.filter(
  (item) => item.type === 'iframe' && item.url.startsWith('blob:')
)) {
  const frameCdp = new Cdp(target.webSocketDebuggerUrl);
  await frameCdp.open();
  const probe = await frameCdp.evaluate(AMARK_PROBE);
  frameCdp.close();
  if (probe?.title === 'Amark') {
    amark = probe;
    break;
  }
}

let after = before;
if (RELOAD) {
  const reloaded = mainCdp.once('Page.loadEventFired');
  await mainCdp.send('Page.enable');
  await mainCdp.send('Page.reload', { ignoreCache: true });
  await Promise.race([reloaded, new Promise((resolve) => setTimeout(resolve, 8000))]);
  await new Promise((resolve) => setTimeout(resolve, 1800));
  after = await mainCdp.evaluate(PROBE);
} else {
  await mainCdp.evaluate(`(() => {
    document.body.className = ${JSON.stringify(bodyClassBefore)};
    window.__agForestSkin.refresh();
    return new Promise((resolve) => setTimeout(() => resolve(true), 400));
  })()`);
}
mainCdp.close();

const checks = {
  mainStyle: before.styleTag,
  mainOwnAttributes: before.skin === 'forest-night' || before.skin === 'meadow',
  sidebarApi: before.sidebarEnhance.api === true,
  powerToolsApi: before.powerTools.api === true && before.powerTools.bridge === true,
  powerToolsDefaults:
    before.powerTools.state?.branch === true && before.powerTools.state?.edit === true,
  inputToolsApi: before.inputTools.api === true && before.inputTools.bridge === true,
  inputToolsDefaults: ['paste', 'oversizedDrop', 'folderDrop', 'fileMenu', 'sshPaste'].every(
    (key) => before.inputTools.state?.[key] === true
  ),
  foreignTagsDoNotProvideSkin: !before.codexThemeHasSkinColors,
  worksWithoutForeignTags: standalone.styleTag && standalone.background === before.background,
  lightSkin: light.skin === 'meadow' && light.background === '#F4F7F2',
  mainDarkColors:
    before.mode !== 'dark' ||
    (before.background === '#082614' && before.sidebar === '#1D4033'),
  iframeStyle: !frame || iframe?.styleTag === true,
  iframeFollowsMode: !frame || iframe?.mode === light.mode,
  powerToolsMainOnly: !frame || iframe?.powerTools?.api === false,
  inputToolsMainOnly: !frame || iframe?.inputTools?.api === false,
  fileBridgeMainOnly: !frame || iframe?.inputTools?.bridge === false,
  amarkStyle:
    !amark ||
    (amark.marker === '' &&
      amark.styleTag === true &&
      amark.bgPrimary === (before.mode === 'dark' ? '#082614' : '#F4F7F2')),
  reloadKeepsSkin: !RELOAD || (after.styleTag && after.skin === before.skin),
  reloadRestoresMode: !RELOAD || after.mode === before.mode
};

console.log(
  JSON.stringify({ port, reload: RELOAD, before, standalone, light, iframe, amark, after, checks }, null, 2)
);
if (Object.values(checks).some((value) => !value)) process.exit(1);
