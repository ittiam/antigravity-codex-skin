#!/usr/bin/env node
/**
 * 幽林深色 · Antigravity 独立皮肤注入 daemon
 *
 * 不依赖 antigravity-codex-theme 的任何文件或运行时：
 * 1. 从 Antigravity 的 DevToolsActivePort 发现 CDP 端口；
 * 2. 通过 /json/list 找到主窗口与 plugin:// iframe；
 * 3. 用 Page.addScriptToEvaluateOnNewDocument 保证新文档自动注入；
 * 4. 监视 skin/skin.css 与 skin/skin.js，文件变化后热更新。
 *
 * 用法：
 *   node forest-skin.mjs            常驻
 *   node forest-skin.mjs --once     注入一次后退出（调试）
 *   node forest-skin.mjs --verbose  输出目标发现细节
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { startFileBridge } from './file-bridge.mjs';

const __filename = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(__filename), '..');
const CSS_PATH = path.join(ROOT, 'skin', 'skin.css');
const JS_PATH = path.join(ROOT, 'skin', 'skin.js');
const SIDEBAR_CSS_PATH = path.join(ROOT, 'skin', 'sidebar-enhance.css');
const SIDEBAR_JS_PATH = path.join(ROOT, 'skin', 'sidebar-enhance.js');
const POWER_CSS_PATH = path.join(ROOT, 'skin', 'power-tools.css');
const POWER_JS_PATH = path.join(ROOT, 'skin', 'power-tools.js');
const INPUT_JS_PATH = path.join(ROOT, 'skin', 'input-tools.js');
const NATIVE_BRIDGE_PATH = path.join(ROOT, 'skin', 'native-bridge.js');
const AMARK_CSS_PATH = path.join(ROOT, 'skin', 'amark.css');
const AMARK_JS_PATH = path.join(ROOT, 'skin', 'amark.js');
const PID_PATH = path.join(ROOT, 'daemon.pid');
const LOG_PATH = path.join(ROOT, 'daemon.log');

const args = new Set(process.argv.slice(2));
const ONCE = args.has('--once');
const VERBOSE = args.has('--verbose');

const DISCOVER_MS = 1500;
const FILE_MS = 800;

function log(...parts) {
  const line = `[${new Date().toISOString()}] ${parts.join(' ')}`;
  console.log(line);
  try {
    fs.appendFileSync(LOG_PATH, line + '\n', 'utf8');
  } catch (e) {}
}

function debug(...parts) {
  const line = `[${new Date().toISOString()}] [debug] ${parts.join(' ')}`;
  if (VERBOSE) console.log(line);
  try {
    fs.appendFileSync(LOG_PATH, line + '\n', 'utf8');
  } catch (e) {}
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function trimLog() {
  try {
    const stat = fs.statSync(LOG_PATH);
    if (stat.size > 1024 * 1024) fs.writeFileSync(LOG_PATH, '', 'utf8');
  } catch (e) {}
}

function acquirePid() {
  try {
    const raw = fs.readFileSync(PID_PATH, 'utf8').trim();
    const pid = Number(raw);
    if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) {
      try {
        process.kill(pid, 0);
        log(`daemon already running (pid ${pid})`);
        process.exit(0);
      } catch (e) {}
    }
  } catch (e) {}
  fs.writeFileSync(PID_PATH, String(process.pid), 'utf8');
}

function releasePid() {
  try {
    const raw = fs.readFileSync(PID_PATH, 'utf8').trim();
    if (Number(raw) === process.pid) fs.unlinkSync(PID_PATH);
  } catch (e) {}
}

// Electron 的 userData 目录在 Windows 是 %APPDATA%，DevToolsActivePort 由
// app.commandLine.appendSwitch('remote-debugging-port', '0') 写入。启动入口必须带
// --remote-debugging-port=0；install.ps1 会检查并提示。
function readPort() {
  const envPort = Number(process.env.AG_FOREST_SKIN_CDP_PORT);
  if (Number.isInteger(envPort) && envPort > 0) return envPort;

  const home = os.homedir();
  const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const candidates = [
    path.join(appData, 'Antigravity', 'DevToolsActivePort'),
    path.join(appData, 'Antigravity - Insiders', 'DevToolsActivePort'),
    path.join(home, 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort'),
    path.join(home, '.config', 'Antigravity', 'DevToolsActivePort')
  ];
  for (const file of candidates) {
    try {
      const raw = fs.readFileSync(file, 'utf8').trim();
      const port = Number(raw.split(/\r?\n/)[0]);
      if (Number.isInteger(port) && port > 0) return port;
    } catch (e) {}
  }
  return 0;
}

async function fetchTargets(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`, {
      signal: AbortSignal.timeout(1800)
    });
    if (!res.ok) return [];
    const list = await res.json();
    return Array.isArray(list) ? list : [];
  } catch (e) {
    return [];
  }
}

function isMainPage(target) {
  if (!target || target.type !== 'page') return false;
  const url = String(target.url || '');
  if (!url || url.startsWith('devtools://') || url.startsWith('data:')) return false;
  if (String(target.title || '').includes('Launchpad')) return false;
  return /^(https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/|vscode-file:\/\/)/.test(url);
}

// 蜂群等插件页是独立的 plugin:// iframe target，必须单独 attach 才能进入它的 DOM。
function isPluginFrame(target) {
  return Boolean(target && target.type === 'iframe' && String(target.url || '').startsWith('plugin://'));
}

// Amark 是 MCP App 的 blob: iframe，target.title 在加载时会退化成 blob URL，
// 不能据此识别。先把所有非 plugin:// iframe 纳入 attach，再由 amark.js 在文档内判断。
function isAmarkFrame(target) {
  return Boolean(
    target &&
      target.type === 'iframe' &&
      !String(target.url || '').startsWith('plugin://')
  );
}

function targetOrigin(target) {
  try {
    return new URL(target.url).origin;
  } catch (e) {
    return String(target.url || '').slice(0, 48);
  }
}

class CdpSession {
  constructor(daemon, target) {
    this.daemon = daemon;
    this.target = target;
    this.id = target.id;
    this.kind =
      target.type === 'iframe' ? (isPluginFrame(target) ? 'plugin' : 'amark') : 'page';
    this.ws = null;
    this.ready = false;
    this.nextId = 0;
    this.pending = new Map();
    this.scriptId = null;
    this.injectedHash = '';
    this.queue = Promise.resolve();
    this.failedAt = 0;
  }

  isIframe() {
    return this.target.type === 'iframe';
  }

  async connect() {
    if (this.ready || this.ws) return;
    const url = this.target.webSocketDebuggerUrl;
    if (!url) throw new Error('target has no webSocketDebuggerUrl');
    this.ws = new WebSocket(url);
    this.ws.addEventListener('message', (ev) => this.onMessage(ev));
    this.ws.addEventListener('close', () => this.onClose());
    this.ws.addEventListener('error', () => this.onClose());

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('websocket open timeout')), 8000);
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
        () => {
          clearTimeout(timer);
          reject(new Error('websocket error'));
        },
        { once: true }
      );
    });

    this.ready = true;
    await this.send('Runtime.enable');
    await this.send('Page.enable');
    debug(`attached ${this.target.type} ${targetOrigin(this.target)}`);
    await this.inject();
  }

  onMessage(ev) {
    let msg;
    try {
      msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
    } catch (e) {
      return;
    }
    if (!msg || !msg.id) return;
    const entry = this.pending.get(msg.id);
    if (!entry) return;
    this.pending.delete(msg.id);
    clearTimeout(entry.timer);
    if (msg.error) entry.reject(new Error(msg.error.message || 'CDP error'));
    else entry.resolve(msg);
  }

  onClose() {
    if (!this.ready && !this.ws) return;
    this.ready = false;
    this.ws = null;
    this.scriptId = null;
    this.injectedHash = '';
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('websocket closed'));
    }
    this.pending.clear();
    this.failedAt = Date.now();
    this.daemon.onSessionClosed(this);
  }

  send(method, params = {}, timeoutMs = 10000) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('websocket not open'));
    }
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true
    });
    if (res.result && res.result.exceptionDetails) {
      throw new Error(res.result.exceptionDetails.text || 'evaluate exception');
    }
    return res.result && res.result.result ? res.result.result.value : undefined;
  }

  invalidate() {
    this.injectedHash = '';
    return this.inject();
  }

  inject() {
    const run = () => this.doInject().catch((err) => {
      debug(`inject failed: ${err.message}`);
      throw err;
    });
    this.queue = this.queue.then(run, run);
    return this.queue;
  }

  async doInject() {
    if (!this.ready) return;
    this.kind =
      this.target.type === 'iframe'
        ? (isPluginFrame(this.target) ? 'plugin' : 'amark')
        : 'page';
    const mode = this.kind === 'plugin' ? this.daemon.mainMode || 'dark' : '';
    const payload =
      this.kind === 'amark'
        ? this.daemon.buildAmarkPayload()
        : this.daemon.buildPayload(mode, this.kind === 'page');
    if (payload.hash === this.injectedHash) return;

    if (this.scriptId) {
      try {
        await this.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: this.scriptId });
      } catch (e) {}
      this.scriptId = null;
    }

    let added;
    try {
      added = await this.send('Page.addScriptToEvaluateOnNewDocument', {
        source: payload.source,
        runImmediately: true
      });
    } catch (e) {
      added = await this.send('Page.addScriptToEvaluateOnNewDocument', { source: payload.source });
    }
    this.scriptId = added.result ? added.result.identifier : null;

    // runImmediately 在旧版 Chromium 可能不执行当前文档，再补一次幂等注入。
    await this.evaluate(payload.source);
    this.injectedHash = payload.hash;
    debug(
      `injected ${this.kind} ${targetOrigin(this.target)} mode=${mode || 'auto'}`
    );
  }

  close() {
    try {
      this.ws && this.ws.close();
    } catch (e) {}
    this.onClose();
  }
}

class Daemon {
  constructor() {
    this.sessions = new Map();
    this.base = null;
    this.lastPort = 0;
    this.lastFileKey = '';
    this.mainMode = '';
    this.stopping = false;
    this.discovering = false;
    this.lastAttachError = '';
    this.emptyTargetsLogged = false;
    this.fileBridge = null;
  }

  async loadSkin() {
    const css = fs.readFileSync(CSS_PATH, 'utf8');
    const js = fs.readFileSync(JS_PATH, 'utf8');
    const sidebarCss = fs.readFileSync(SIDEBAR_CSS_PATH, 'utf8');
    const sidebarJs = fs.readFileSync(SIDEBAR_JS_PATH, 'utf8');
    const powerCss = fs.readFileSync(POWER_CSS_PATH, 'utf8');
    const powerJs = fs.readFileSync(POWER_JS_PATH, 'utf8');
    const inputJs = fs.readFileSync(INPUT_JS_PATH, 'utf8');
    const nativeBridgeJs = fs.readFileSync(NATIVE_BRIDGE_PATH, 'utf8');
    const amarkCss = fs.readFileSync(AMARK_CSS_PATH, 'utf8');
    const amarkJs = fs.readFileSync(AMARK_JS_PATH, 'utf8');
    const hash = crypto
      .createHash('sha256')
      .update(css)
      .update('\0')
      .update(js)
      .update('\0')
      .update(sidebarCss)
      .update('\0')
      .update(sidebarJs)
      .update('\0')
      .update(powerCss)
      .update('\0')
      .update(nativeBridgeJs)
      .update('\0')
      .update(powerJs)
      .update('\0')
      .update(inputJs)
      .digest('hex')
      .slice(0, 16);
    const amarkHash = crypto
      .createHash('sha256')
      .update(amarkCss)
      .update('\0')
      .update(amarkJs)
      .digest('hex')
      .slice(0, 16);
    this.base = {
      css,
      js,
      sidebarCss,
      sidebarJs,
      powerCss,
      powerJs,
      inputJs,
      nativeBridgeJs,
      hash,
      amarkCss,
      amarkJs,
      amarkHash
    };
    log(
      `skin loaded ${hash} css=${css.length} js=${js.length} sidebarCss=${sidebarCss.length} sidebarJs=${sidebarJs.length} powerCss=${powerCss.length} nativeBridgeJs=${nativeBridgeJs.length} powerJs=${powerJs.length} inputJs=${inputJs.length} amark=${amarkHash} amarkCss=${amarkCss.length} amarkJs=${amarkJs.length}`
    );
  }

  buildPayload(mode, withSidebar = false) {
    const bridge = withSidebar && this.fileBridge
      ? { port: this.fileBridge.port, token: this.fileBridge.token }
      : null;
    const hash =
      this.base.hash +
      '|' +
      (mode || 'auto') +
      (withSidebar ? '|sidebar' : '') +
      (bridge ? `|bridge:${bridge.port}:${bridge.token.slice(0, 8)}` : '');
    const css = withSidebar
      ? this.base.css + '\n' + this.base.sidebarCss + '\n' + this.base.powerCss
      : this.base.css;
    const js = withSidebar
      ? this.base.js +
        '\n' +
        this.base.sidebarJs +
        '\n' +
        this.base.nativeBridgeJs +
        '\n' +
        this.base.powerJs +
        '\n' +
        this.base.inputJs
      : this.base.js;
    const source = `(() => {
  const HASH = ${JSON.stringify(hash)};
  const CSS = ${JSON.stringify(css)};
  const MODE = ${JSON.stringify(mode || '')};
  const SIDEBAR = ${withSidebar ? 'true' : 'false'};
  window.__AG_FOREST_FILE_BRIDGE__ = ${JSON.stringify(bridge)};
  const boot = () => {
    const root = document.documentElement;
    // Page.addScriptToEvaluateOnNewDocument 在 document_start 执行时 documentElement 可能尚未创建，
    // 直接 return 会让刷新后的新文档永远丢皮肤；此时等 DOMContentLoaded 再重试。
    if (!root) {
      document.addEventListener('DOMContentLoaded', boot, { once: true });
      return;
    }
    if (window.__AG_FOREST_SKIN_HASH__ === HASH &&
        document.getElementById('ag-forest-skin-style') &&
        (!SIDEBAR || (window.__agForestSidebar && window.__agForestPowerTools))) return;
    if (typeof window.__agForestSkinDispose === 'function') {
      try { window.__agForestSkinDispose(); } catch (e) {}
    }
    window.__AG_FOREST_SKIN_HASH__ = HASH;
    window.__AG_FOREST_SKIN_FORCED_MODE__ = MODE || '';
    let style = document.getElementById('ag-forest-skin-style');
    if (!style) {
      style = document.createElement('style');
      style.id = 'ag-forest-skin-style';
      style.setAttribute('data-ag-forest-skin', '');
    }
    style.textContent = CSS;
    (document.head || root).appendChild(style);
    (function () {
${js}
    })();
  };
  boot();
})();`;
    return { source, hash };
  }

  buildAmarkPayload() {
    const hash = this.base.amarkHash + '|amark';
    const source = `(() => {
  const HASH = ${JSON.stringify(hash)};
  if (window.__AG_FOREST_AMARK_HASH__ === HASH && document.getElementById('ag-forest-amark-style')) return;
  window.__AG_FOREST_AMARK_HASH__ = HASH;
  window.__AG_FOREST_AMARK_CSS__ = ${JSON.stringify(this.base.amarkCss)};
  (function () {
${this.base.amarkJs}
  })();
})();`;
    return { source, hash };
  }

  mainSession() {
    for (const session of this.sessions.values()) {
      if (session.ready && !session.isIframe()) return session;
    }
    return null;
  }

  onSessionClosed(session) {
    if (this.sessions.get(session.id) === session) {
      debug(`detached ${session.target.type} ${targetOrigin(session.target)}`);
    }
  }

  closeAll() {
    for (const session of [...this.sessions.values()]) {
      session.close();
    }
    this.sessions.clear();
    this.mainMode = '';
  }

  async discover() {
    if (this.stopping || this.discovering) return;
    this.discovering = true;
    debug('discover start');
    try {
      const port = readPort();
      if (!port) {
        if (this.lastPort) {
          log('DevToolsActivePort not found; waiting for Antigravity');
          this.closeAll();
          this.lastPort = 0;
        }
        return;
      }
      if (port !== this.lastPort) {
        if (this.lastPort) this.closeAll();
        this.lastPort = port;
        log(`CDP port ${port}`);
      }

      const list = await fetchTargets(port);
      debug(`targets ${list.length}`);
      if (list.length === 0) {
        if (!this.emptyTargetsLogged) {
          this.emptyTargetsLogged = true;
          log('no CDP targets yet; waiting for Antigravity window');
        }
      } else {
        this.emptyTargetsLogged = false;
      }
      const wanted = new Map();
      for (const target of list) {
        if (isMainPage(target) || isPluginFrame(target) || isAmarkFrame(target)) {
          wanted.set(target.id, target);
        }
      }
      debug(`wanted ${wanted.size}`);

      for (const [id, session] of [...this.sessions]) {
        if (!wanted.has(id)) {
          session.close();
          this.sessions.delete(id);
        }
      }

      for (const [id, target] of wanted) {
        const existing = this.sessions.get(id);
        if (existing) {
          if (existing.target.webSocketDebuggerUrl !== target.webSocketDebuggerUrl) {
            existing.close();
            this.sessions.delete(id);
          } else {
            existing.target = target;
            continue;
          }
        }
        const session = new CdpSession(this, target);
        this.sessions.set(id, session);
        session.connect().then(
          () => {
            this.lastAttachError = '';
          },
          (err) => {
            const message = `attach failed ${target.type} ${targetOrigin(target)}: ${err.message}`;
            if (message !== this.lastAttachError) {
              this.lastAttachError = message;
              log(message);
            }
            session.failedAt = Date.now();
            if (this.sessions.get(id) === session) this.sessions.delete(id);
            try {
              session.ws && session.ws.close();
            } catch (e) {}
          }
        );
      }

      await this.syncIframeMode();
    } finally {
      debug('discover end');
      this.discovering = false;
    }
  }

  async syncIframeMode() {
    const main = this.mainSession();
    if (!main || !this.base) return;
    let mode = '';
    try {
      mode = await main.evaluate(
        "document.documentElement.getAttribute('data-ag-skin-mode') || ''"
      );
    } catch (e) {
      return;
    }
    if (mode !== 'dark' && mode !== 'light') return;
    if (mode === this.mainMode) return;
    this.mainMode = mode;
    debug(`main mode ${mode}`);
    for (const session of this.sessions.values()) {
      if (session.isIframe() && session.ready) session.invalidate().catch(() => {});
    }
  }

  async checkFiles() {
    if (this.stopping) return;
    try {
      const a = fs.statSync(CSS_PATH);
      const b = fs.statSync(JS_PATH);
      const c = fs.statSync(AMARK_CSS_PATH);
      const d = fs.statSync(AMARK_JS_PATH);
      const e = fs.statSync(SIDEBAR_CSS_PATH);
      const f = fs.statSync(SIDEBAR_JS_PATH);
      const g = fs.statSync(POWER_CSS_PATH);
      const h = fs.statSync(NATIVE_BRIDGE_PATH);
      const i = fs.statSync(POWER_JS_PATH);
      const j = fs.statSync(INPUT_JS_PATH);
      const key = `${a.mtimeMs}:${a.size}:${b.mtimeMs}:${b.size}:${c.mtimeMs}:${c.size}:${d.mtimeMs}:${d.size}:${e.mtimeMs}:${e.size}:${f.mtimeMs}:${f.size}:${g.mtimeMs}:${g.size}:${h.mtimeMs}:${h.size}:${i.mtimeMs}:${i.size}:${j.mtimeMs}:${j.size}`;
      if (key === this.lastFileKey) return;
      this.lastFileKey = key;
      await this.loadSkin();
      for (const session of this.sessions.values()) {
        if (session.ready) session.invalidate().catch(() => {});
      }
    } catch (e) {
      // 编辑器保存瞬间可能短暂读不到文件，下一轮重试。
      this.lastFileKey = '';
    }
  }

  async start() {
    trimLog();
    try {
      this.fileBridge = await startFileBridge({
        dataDir: path.join(
          process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
          'AntigravityForestSkin',
          'data'
        ),
        log: debug
      });
    } catch (error) {
      this.fileBridge = null;
      log('file bridge unavailable:', error?.message || String(error));
    }
    await this.loadSkin();
    try {
      const a = fs.statSync(CSS_PATH);
      const b = fs.statSync(JS_PATH);
      const c = fs.statSync(AMARK_CSS_PATH);
      const d = fs.statSync(AMARK_JS_PATH);
      const e = fs.statSync(SIDEBAR_CSS_PATH);
      const f = fs.statSync(SIDEBAR_JS_PATH);
      const g = fs.statSync(POWER_CSS_PATH);
      const h = fs.statSync(NATIVE_BRIDGE_PATH);
      const i = fs.statSync(POWER_JS_PATH);
      const j = fs.statSync(INPUT_JS_PATH);
      this.lastFileKey = `${a.mtimeMs}:${a.size}:${b.mtimeMs}:${b.size}:${c.mtimeMs}:${c.size}:${d.mtimeMs}:${d.size}:${e.mtimeMs}:${e.size}:${f.mtimeMs}:${f.size}:${g.mtimeMs}:${g.size}:${h.mtimeMs}:${h.size}:${i.mtimeMs}:${i.size}:${j.mtimeMs}:${j.size}`;
    } catch (e) {}
    await this.discover();
    if (ONCE) return;

    const discoverTimer = setInterval(() => {
      this.discover().catch((err) => debug(`discover: ${err.message}`));
    }, DISCOVER_MS);
    const fileTimer = setInterval(() => {
      this.checkFiles().catch((err) => debug(`files: ${err.message}`));
    }, FILE_MS);

    const stop = () => {
      if (this.stopping) return;
      this.stopping = true;
      clearInterval(discoverTimer);
      clearInterval(fileTimer);
      this.closeAll();
      void this.fileBridge?.close?.();
      releasePid();
      process.exit(0);
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    process.on('SIGHUP', stop);
  }
}

if (typeof WebSocket === 'undefined') {
  console.error('需要 Node.js 22+（全局 WebSocket）。');
  process.exit(1);
}

process.on('uncaughtException', (err) => {
  log('uncaught', err && (err.stack || err.message || String(err)));
});
process.on('unhandledRejection', (err) => {
  log('unhandled', err && (err.stack || err.message || String(err)));
});

acquirePid();
const daemon = new Daemon();
daemon.start().then(
  () => {
    if (ONCE) {
      void daemon.fileBridge?.close?.();
      releasePid();
      setTimeout(() => process.exit(0), 300);
    }
  },
  (err) => {
    releasePid();
    console.error(err);
    process.exit(1);
  }
);
