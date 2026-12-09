import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const JS_SRC = fs.readFileSync(path.join(ROOT, 'skin', 'commander.js'), 'utf8');
const CSS_SRC = fs.readFileSync(path.join(ROOT, 'skin', 'commander.css'), 'utf8');
const FSKIN_SRC = fs.readFileSync(path.join(ROOT, 'daemon', 'forest-skin.mjs'), 'utf8');

const fakeNow = 1734000000000;

const SETTINGS = {
  commanderEnabled: true,
  defaultPermission: 'read-only',
  defaultAgentId: 'codex-acp',
  defaultModel: null,
  defaultReasoningEffort: null,
  autoWorktree: true,
  defaultWaitMs: 3600000,
  agents: []
};
const AGENTS = [
  {
    id: 'codex-acp',
    name: 'Codex ACP',
    protocol: 'acp',
    enabled: true,
    builtin: true,
    command: 'codex',
    args: ['acp'],
    installed: true,
    resolvedExecutable: 'C:/bin/codex.cmd',
    connected: true,
    models: [{ value: 'o3', name: 'o3' }, { value: 'o4-mini', name: 'o4-mini' }],
    reasoningOptions: [{ value: 'low', name: '低' }, { value: 'high', name: '高' }],
    currentModel: 'o3',
    currentReasoningEffort: 'high',
    probeError: null
  },
  {
    id: 'gemini-cli',
    name: 'Gemini CLI',
    protocol: 'cli',
    enabled: false,
    builtin: true,
    command: 'gemini',
    args: ['-p'],
    installed: false,
    resolvedExecutable: null,
    connected: false,
    models: [],
    reasoningOptions: [],
    currentModel: null,
    currentReasoningEffort: null,
    probeError: null
  }
];
const TASK = {
  taskId: 't-1',
  agentId: 'codex-acp',
  agentName: 'Codex ACP',
  model: 'o3',
  reasoningEffort: null,
  permission: 'read-only',
  prompt: '修复测试',
  requestedCwd: 'C:/repo',
  effectiveCwd: 'C:/repo/.worktrees/t-1',
  isolation: 'worktree',
  worktree: { branch: 'agfs/t-1', worktreePath: 'C:/repo/.worktrees/t-1' },
  worktreeState: 'active',
  status: 'running',
  outputText: 'hello',
  thoughtSummary: 'thinking',
  error: null,
  toolActivities: [{ title: 'cmd.exe /c', kind: 'exec', status: 'completed' }],
  diffSummary: { changedFiles: [{ path: 'src/a.js', status: 'modified' }], statText: '1 file', diffPreview: '', truncated: false },
  usage: null,
  createdAt: fakeNow - 30000,
  updatedAt: fakeNow,
  completedAt: null
};
const APPROVAL = {
  approvalId: 'ap-1',
  taskId: 't-1',
  agentId: 'codex-acp',
  toolName: 'bash',
  summary: 'rm -rf dist',
  rawInput: { command: 'rm -rf dist' },
  reason: 'fully enabled',
  riskLevel: 'high',
  createdAt: fakeNow
};
const DASHBOARD = {
  settings: SETTINGS,
  agents: AGENTS,
  tasks: [TASK],
  pendingApprovals: [APPROVAL],
  serverTime: fakeNow
};
const COMPLETED_TASK = { ...TASK, status: 'completed', completedAt: fakeNow - 1000, worktreeState: 'active' };
const COMPLETED_DASHBOARD = { ...DASHBOARD, tasks: [COMPLETED_TASK] };

function handlersFromCalls(calls) {
  return new Map(calls);
}

class MockEl {
  constructor(tag, owner) {
    this.tagName = String(tag || 'div').toUpperCase();
    this.owner = owner;
    this.children = [];
    this.parentNode = null;
    this.attrs = new Map();
    this.dataset = {};
    this.style = { display: '' };
    this._value = '';
    this.className = '';
    this.innerHTML = '';
    this.textContent = '';
    this.isConnected = true;
    this.listeners = new Map();
    this.disabled = false;
    this.readOnly = false;
    this.title = '';
    this.placeholder = '';
    this.value = '';
    this.selected = false;
    this.label = '';
    this.rows = 0;
    this.type = '';
  }
  get classList() {
    const self = this;
    return {
      get value() {
        return self.className;
      },
      contains(name) {
        return (' ' + self.className + ' ').includes(' ' + name + ' ');
      },
      add(name) {
        self.className = self.className ? self.className + ' ' + name : name;
      },
      remove(name) {
        self.className = (' ' + self.className + ' ').replace(' ' + name + ' ', ' ').trim();
      }
    };
  }
  setAttribute(name, value) {
    this.attrs.set(name, String(value));
    if (name === 'class') this.className = String(value);
    if (name === 'value') this.value = String(value);
    // 与真实 DOM 一致：data-* 属性同步到 dataset，动作处理器依赖它
    if (String(name).startsWith('data-')) this.dataset[String(name).slice(5)] = String(value);
    if (name === 'style') {
      const m = /display\s*:\s*([^;]+)/.exec(String(value));
      if (m) this.style.display = m[1];
    }
  }
  getAttribute(name) {
    return this.attrs.has(name) ? this.attrs.get(name) : null;
  }
  removeAttribute(name) {
    this.attrs.delete(name);
    if (String(name).startsWith('data-')) delete this.dataset[String(name).slice(5)];
  }
  appendChild(child) {
    if (!child || child === this) return child;
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild(child) {
    const i = this.children.indexOf(child);
    if (i >= 0) this.children.splice(i, 1);
    child.parentNode = null;
    return child;
  }
  insertBefore(child, ref) {
    if (!child || child === this) return child;
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    if (ref) {
      const i = this.children.indexOf(ref);
      if (i >= 0) this.children.splice(i, 0, child);
      else this.children.push(child);
    } else this.children.push(child);
    return child;
  }
  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
    this.isConnected = false;
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  removeEventListener(type, fn) {
    const list = this.listeners.get(type);
    if (list) this.listeners.set(type, list.filter((f) => f !== fn));
  }
  dispatchEvent(event) {
    if (event?.type) this._emit(event.type, event);
    return true;
  }
  click() {
    this._emit('click', { type: 'click', preventDefault() {}, stopPropagation() {}, target: this });
  }
  _emit(type, event) {
    for (const fn of this.listeners.get(type) || []) fn.call(this, event);
  }
  contains(node) {
    for (let cur = node; cur; cur = cur.parentNode) if (cur === this) return true;
    return false;
  }
  closest(sel) {
    const matches = this.owner.makeMatches(sel);
    for (let cur = this; cur; cur = cur.parentNode) if (matches(cur)) return cur;
    return null;
  }
  matches(sel) {
    return this.owner.makeMatches(sel)(this);
  }
  querySelector(sel) {
    return findFirst(this, this.owner.makeMatches(sel));
  }
  querySelectorAll(sel) {
    return findAll(this, this.owner.makeMatches(sel));
  }
  get firstChild() {
    return this.children[0] || null;
  }
  get lastChild() {
    return this.children[this.children.length - 1] || null;
  }
  get textContent() {
    return this._textContentCache ?? '';
  }
  set textContent(value) {
    this._textContentCache = value;
  }
  get innerHTML() {
    return this._innerHTMLCache ?? '';
  }
  set innerHTML(value) {
    this._innerHTMLCache = value;
    if (value === '') this.children = []; // 与真实 DOM 行为一致：innerHTML 清空即移除子节点
  }
}

function firstNestedText(node) {
  let out = node.innerHTML || '';
  for (const child of node.children) {
    const t = firstNestedText(child);
    if (t) out += (out ? ' ' : '') + t;
  }
  return out;
}

function makeOwner() {
  const owner = {};
  const doc = { createElement: (tag) => new MockEl(tag, owner), body: new MockEl('body', owner), addEventListener() {} };
  owner.doc = doc;
  owner.makeMatches = (sel) => {
    const s = String(sel);
    if (s.startsWith('.')) return (el) => (' ' + el.className + ' ').includes(' ' + s.slice(1) + ' ');
    const attr = /^\[([^\]~=]+)(?:="([^"]*)")?\]$/.exec(s);
    if (attr) {
      const [, name, value] = attr;
      return value === undefined ? (el) => el.attrs.has(name) : (el) => el.attrs.get(name) === value;
    }
    return () => false;
  };
  owner.getElementById = (id) => {
    if (id === doc.body.id) return doc.body;
    for (const child of doc.body.children) if (child.attrs.get('id') === id) return child;
    return null;
  };
  return owner;
}

function findFirst(node, pred) {
  if (pred(node)) return node;
  for (const child of node.children) {
    const hit = findFirst(child, pred);
    if (hit) return hit;
  }
  return null;
}

function findAll(node, pred, out = []) {
  if (pred(node)) out.push(node);
  for (const child of node.children) findAll(child, pred, out);
  return out;
}

function loadModule({ now = fakeNow, confirm = true } = {}) {
  const owner = makeOwner();
  const sandbox = {
    window: {},
    document: owner.doc,
    location: { href: 'http://antigravity.test/' },
    navigator: { userAgent: 'test' },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    AbortController: globalThis.AbortController,
    fetch: globalThis.fetch,
    console,
    URL,
    confirm: () => confirm,
    Date,
    JSON,
    Math,
    RegExp,
    String,
    Number,
    Boolean,
    Array,
    Object,
    Map,
    Set,
    Promise,
    Error,
    parseInt,
    parseFloat,
    isNaN,
    isFinite
  };
  sandbox.window.confirm = () => confirm;
  sandbox.window.location = sandbox.location;
  sandbox.window.__AG_FOREST_FILE_BRIDGE__ = { port: 41114, token: 'tok' };
  sandbox.window.__AG_FOREST_DATA__ = { hash: 'h', mode: '', sidebar: true };
  // fetch 晚绑定：测试通过覆写 globalThis.fetch 替换 RPC 桩
  sandbox.fetch = (...args) => globalThis.fetch(...args);
  sandbox.globalThis = sandbox;
  sandbox.document.getElementById = (id) => {
    if (id === 'body') return owner.doc.body;
    for (const child of owner.doc.body.children) if (child.attrs.get('id') === id) return child;
    return null;
  };
  const fn = new Function('ctx', 'window', 'document', 'location', 'navigator', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'AbortController', 'fetch', 'console', 'confirm', 'globalThis', `${JS_SRC}\n;return ctx.__agCommanderExports;`);
  const exposeCtx = { __agCommanderExposeForTest: true };
  const exports = fn(exposeCtx, sandbox.window, owner.doc, sandbox.location, sandbox.navigator, sandbox.setTimeout, sandbox.clearTimeout, sandbox.setInterval, sandbox.clearInterval, sandbox.AbortController, sandbox.fetch, sandbox.console, sandbox.confirm, sandbox.globalThis);
  return { exports, sandbox, doc: owner.doc, owner };
}

async function waitFor(fn, ms = 1000) {
  const start = Date.now();
  for (;;) {
    if (fn()) return;
    if (Date.now() - start > ms) throw new Error('waitFor 超时');
    await new Promise((r) => setTimeout(r, 5));
  }
}

function readPanelChildren(ex) {
  return ex.panel.children;
}

function tabCount(ex) {
  return ex.panel.children[1].children.length;
}

function clickTab(ex, index) {
  ex.panel.children[1].children[index].click();
}

function clickByAction(ex, action, ds = {}, root = ex.panel) {
  const node = findAll(root, (n) => n.attrs.get('data-action') === action).find((n) =>
    Object.entries(ds).every(([k, v]) => n.attrs.get(`data-${k}`) === v)
  );
  if (!node) return null;
  node.click();
  return node;
}

function installRpc({ app, handler }) {
  // app: {rpcRoutes?:Map} handler: (method, params) => any | throws Error
  const routes = new Map();
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    try {
      const data = await handler(body.method, body);
      return { ok: true, json: async () => ({ ok: true, data }) };
    } catch (err) {
      return { ok: true, json: async () => ({ ok: false, error: String(err?.message || err) }) };
    }
  };
  return routes;
}

async function bootWithDashboard(t, dashboard = DASHBOARD) {
  const calls = [];
  const handlers = new Map([
    ['commander.dashboard.get', () => dashboard],
    ['commander.task.status', () => ({ tasks: dashboard.tasks, pendingApprovals: dashboard.pendingApprovals, serverTime: fakeNow })]
  ]);
  const stub = { rpcCalls: calls, handlers };
  t.ex.sandbox.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    const h = handlers.get(body.method);
    if (!h) return { ok: true, json: async () => ({ ok: false, error: `Unknown method ${body.method}` }) };
    return { ok: true, json: async () => ({ ok: true, data: await h(body.method, body) }) };
  };
  t.ex.openPanel();
  await waitFor(() => t.ex.state && readPanelChildren(t.ex).length >= 3);
  return stub;
}

test('commander css 与注入清单接线', () => {
  const open = (CSS_SRC.match(/\{/g) || []).length;
  const close = (CSS_SRC.match(/\}/g) || []).length;
  assert.equal(open, close, 'css 花括号配平');
  for (const cls of ['.ag-cmd-launcher', '.ag-cmd-panel', '.ag-cmd-card', '.ag-cmd-toast', '.ag-cmd-modal-backdrop']) {
    assert.ok(CSS_SRC.includes(cls), `缺少样式 ${cls}`);
  }
  assert.ok(FSKIN_SRC.includes("path.join(ROOT, 'skin', 'commander.js')"), '清单未加 commander.js 路径');
  assert.ok(FSKIN_SRC.includes("path.join(ROOT, 'skin', 'commander.css')"), '清单未加 commander.css 路径');
  assert.ok(FSKIN_SRC.includes('cmdCss') && FSKIN_SRC.includes('cmdJs'), '清单未接入 payload 拼接');
  assert.ok(FSKIN_SRC.includes('.update(cmdCss)') && FSKIN_SRC.includes('.update(cmdJs)'), 'hash 链未包含 commander 文件');
  assert.ok(FSKIN_SRC.includes('this.base.cmdCss') && FSKIN_SRC.includes('this.base.cmdJs'), 'payload 未拼 commander css/js');
});

test('徽标与启动按钮：待审批计数', async () => {
  const ex = loadModule().exports;
  ex.ensureLauncher();
  ex.updateBadge({ pendingApprovals: [{}, {}] });
  const badge = ex.launcher.querySelector('.ag-cmd-badge');
  assert.ok(badge, '徽标元素缺失');
  assert.equal(badge.textContent, '2');
  assert.equal(badge.attrs.get('data-active'), '1');
  ex.updateBadge({ pendingApprovals: [] });
  assert.equal(badge.textContent, '');
  assert.equal(badge.attrs.get('data-active'), '0');
});

test('面板渲染 header / tabs / workers 分区', async () => {
  const ex = loadModule().exports;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true, data: DASHBOARD }) });
  ex.openPanel();
  await waitFor(() => ex.state && ex.panel.children.length >= 3);
  const headerText = firstNestedText(ex.panel.children[0]);
  assert.ok(headerText.includes('Agent Commander'), '品牌缺失');
  assert.ok(headerText.includes('停用指挥'), '指挥 toggle 缺失');
  assert.ok(headerText.includes('刷新探测'), '刷新探测按钮缺失');
  assert.equal(tabCount(ex), 3, '应有三个页签');
  const tabsText = firstNestedText(ex.panel.children[1]);
  assert.ok(tabsText.includes('运行看板'), '运行看板页签缺失');
  assert.ok(tabsText.includes('待审批 (1)'), '待审批页签缺少计数');
  assert.ok(tabsText.includes('设置'), '设置页签缺失');
  const workers = ex.panel.children[2];
  const allText = firstNestedText(workers);
  assert.ok(allText.includes('Codex ACP'), 'agent 卡缺失');
  assert.ok(allText.includes('ACP'), '协议徽标缺失');
  assert.ok(allText.includes('运行中'), '任务状态徽标缺失');
  assert.ok(allText.includes('待审批'), '待审批徽标缺失');
  assert.ok(allText.includes('已完成'), '工具活动状态缺失');
  assert.ok(allText.includes('派发新任务'), '派发表单缺失');
  assert.ok(allText.includes('变更文件 (1)'), '变更文件列表缺失');
  assert.ok(allText.includes('查看输出摘要'), '输出摘要 details 缺失');
  assert.ok(allText.includes('停止任务'), '停止按钮缺失');
  assert.ok(allText.includes('查看 Diff'), 'Diff 按钮缺失');
});

test('任务详情 details 结构（summary + pre 正文）', async () => {
  const ex = loadModule().exports;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true, data: DASHBOARD }) });
  ex.openPanel();
  await waitFor(() => ex.state && ex.panel.children.length >= 3);
  const details = findFirst(ex.panel, (n) => n.tagName === 'DETAILS');
  assert.ok(details, '缺少 details');
  const summary = details.children[0];
  assert.ok(summary.tagName === 'SUMMARY', '缺少 summary');
  assert.ok(firstNestedText(summary).includes('查看输出摘要'), 'summary 文案缺失');
  const pre = findFirst(details, (n) => n.tagName === 'PRE');
  assert.ok(pre, '缺少 pre 正文');
  assert.ok(firstNestedText(pre).includes('hello'), '输出正文缺失');
});

test('审批 allow / deny 与幂等提示', async () => {
  const ex = loadModule().exports;
  let last = null;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.method === 'commander.approval.resolve') {
      last = body;
      return { ok: true, json: async () => ({ ok: true, data: { ok: true, alreadyResolved: true } }) };
    }
    if (body.method === 'commander.dashboard.get') {
      return { ok: true, json: async () => ({ ok: true, data: DASHBOARD }) };
    }
    return { ok: true, json: async () => ({ ok: false, error: 'Unknown method ' + body.method }) };
  };
  ex.openPanel();
  await waitFor(() => ex.state && ex.panel.children.length >= 3);
  clickTab(ex, 1);
  const btns = findAll(ex.panel, (n) => ['approve', 'deny'].includes(n.attrs.get('data-action')));
  assert.ok(btns.length >= 2, '审批按钮缺失');
  btns[0].click();
  await waitFor(() => last);
  assert.equal(last.approvalId, 'ap-1');
  assert.equal(last.decision, 'allow');
  await new Promise((r) => setTimeout(r, 80)); // 等首次审批的 withBusy 收尾，避免 deny 被忙碌守卫吞掉
  btns[1].click();
  await waitFor(() => last && last.decision === 'deny');
  assert.equal(last.approvalId, 'ap-1');
});

test('审批幂等错误信息提示', async () => {
  const ex = loadModule().exports;
  const toasts = ex.toastLog;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: false, error: 'Approval ap-1 already resolved' }) });
  ex.openPanel();
  await waitFor(() => ex.state || ex.loadError);
  ex.applyPayload(DASHBOARD);
  clickTab(ex, 1);
  const deny = clickByAction(ex, 'deny');
  assert.ok(deny, '拒绝按钮缺失');
  deny.click();
  await waitFor(() => toasts.length > 0);
  assert.ok(/处理|resolved/i.test(toasts[0][0]), `幂等提示不友好: ${toasts[0][0]}`);
  assert.equal(toasts[0][1], 'error');
});

test('task.cancel 触发 RPC', async () => {
  const ex = loadModule().exports;
  const seen = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    seen.push(body);
    if (body.method === 'commander.dashboard.get') return { ok: true, json: async () => ({ ok: true, data: DASHBOARD }) };
    if (body.method === 'commander.task.cancel') return { ok: true, json: async () => ({ ok: true, data: { ...TASK, status: 'cancelled' } }) };
    return { ok: true, json: async () => ({ ok: false, error: 'Unknown method ' + body.method }) };
  };
  ex.openPanel();
  await waitFor(() => ex.state && ex.panel.children.length >= 3);
  const btn = clickByAction(ex, 'cancel-task');
  assert.ok(btn, '停止按钮缺失');
  btn.click();
  await waitFor(() => seen.some((b) => b.method === 'commander.task.cancel'));
  const call = seen.find((b) => b.method === 'commander.task.cancel');
  assert.equal(call.taskId, 't-1');
});

test('task.diff 打开弹窗并展示内容与截断提示', async () => {
  const ex = loadModule().exports;
  const diffs = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.method === 'commander.dashboard.get') return { ok: true, json: async () => ({ ok: true, data: DASHBOARD }) };
    if (body.method === 'commander.task.diff') {
      diffs.push(body);
      return {
        ok: true,
        json: async () => ({
          ok: true,
          data: {
            taskId: 't-1',
            worktree: TASK.worktree,
            diff: {
              changedFiles: TASK.diffSummary.changedFiles,
              statText: '1 file changed',
              diffPreview: 'diff --git a/src/a.js b/src/a.js',
              truncated: body.maxChars < 16000
            }
          }
        })
      };
    }
    return { ok: true, json: async () => ({ ok: false, error: 'Unknown method ' + body.method }) };
  };
  ex.openPanel();
  await waitFor(() => ex.state && ex.panel.children.length >= 3);
  const btn = clickByAction(ex, 'view-diff');
  assert.ok(btn, '查看 Diff 按钮缺失');
  btn.click();
  await waitFor(() => ex.modal);
  assert.ok(diffs.length === 1, `应调用一次 task.diff，实际 ${diffs.length}`);
  assert.equal(diffs[0].taskId, 't-1');
  assert.equal(diffs[0].maxChars, 16000);
  assert.ok(firstNestedText(ex.modal).includes('diff --git'), 'Diff 内容缺失');
  assert.ok(firstNestedText(ex.modal).includes('变更 Diff 审查'), '弹窗标题缺失');
  clickByAction(ex, 'close-diff', {}, ex.modal);
  assert.equal(ex.modal, null, '关闭弹窗失败');
});

test('merge 按 strategy 调用并提示冲突', async () => {
  const ex = loadModule().exports;
  const merges = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.method === 'commander.dashboard.get') return { ok: true, json: async () => ({ ok: true, data: COMPLETED_DASHBOARD }) };
    if (body.method === 'commander.task.merge') {
      merges.push(body);
      return { ok: true, json: async () => ({ ok: true, data: { conflict: true, error: 'Merge conflict in src/a.js', note: null } }) };
    }
    return { ok: true, json: async () => ({ ok: false, error: 'Unknown method ' + body.method }) };
  };
  ex.openPanel();
  await waitFor(() => ex.state && ex.panel.children.length >= 3);
  const strategy = findAll(ex.panel, (n) => n.className.includes('ag-cmd-merge-strategy'))[0];
  assert.ok(strategy, '策略下拉缺失');
  strategy.value = 'merge_commit';
  const btn = clickByAction(ex, 'merge-task');
  assert.ok(btn, '合并按钮缺失');
  btn.click();
  await waitFor(() => merges.length > 0);
  assert.equal(merges[0].strategy, 'merge_commit');
  assert.equal(merges[0].taskId, 't-1');
});

test('discard 有 confirm 拦截', async () => {
  const ex = loadModule({ confirm: false }).exports;
  let discardCalls = 0;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.method === 'commander.dashboard.get') return { ok: true, json: async () => ({ ok: true, data: COMPLETED_DASHBOARD }) };
    if (body.method === 'commander.task.discard') {
      discardCalls++;
      return { ok: true, json: async () => ({ ok: true, data: { ok: true } }) };
    }
    return { ok: true, json: async () => ({ ok: false, error: 'Unknown method ' + body.method }) };
  };
  ex.openPanel();
  await waitFor(() => ex.state && ex.panel.children.length >= 3);
  const btn = clickByAction(ex, 'discard-task');
  assert.ok(btn, '丢弃按钮缺失');
  btn.click();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(discardCalls, 0, 'confirm 拒绝后不应调用 discard');
});

test('discard 确认后调用并提示成功', async () => {
  const ex = loadModule({ confirm: true }).exports;
  const toasts = ex.toastLog;
  const seen = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    seen.push(body);
    if (body.method === 'commander.dashboard.get') return { ok: true, json: async () => ({ ok: true, data: COMPLETED_DASHBOARD }) };
    if (body.method === 'commander.task.discard') return { ok: true, json: async () => ({ ok: true, data: { ok: true } }) };
    return { ok: true, json: async () => ({ ok: false, error: 'Unknown method ' + body.method }) };
  };
  ex.openPanel();
  await waitFor(() => ex.state && ex.panel.children.length >= 3);
  const btn = clickByAction(ex, 'discard-task');
  assert.ok(btn, '丢弃按钮缺失');
  btn.click();
  await waitFor(() => toasts.length > 0);
  assert.ok(seen.some((b) => b.method === 'commander.task.discard'), '应调用 task.discard');
  assert.ok(/已清理/.test(toasts[0][0]), `提示不符: ${toasts[0][0]}`);
  assert.equal(toasts[0][1], 'ok');
});

test('权限切换走 permissions.settings 并刷新 UI', async () => {
  const ex = loadModule().exports;
  const patches = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.method === 'commander.permissions.settings') {
      patches.push(body.patch);
      return { ok: true, json: async () => ({ ok: true, data: { ...SETTINGS, ...body.patch, agents: SETTINGS.agents } }) };
    }
    if (body.method === 'commander.dashboard.get') return { ok: true, json: async () => ({ ok: true, data: DASHBOARD }) };
    return { ok: true, json: async () => ({ ok: false, error: 'Unknown method ' + body.method }) };
  };
  ex.openPanel();
  await waitFor(() => ex.state && ex.panel.children.length >= 3);
  const btn = clickByAction(ex, 'set-tier', { tier: 'workspace-write' });
  assert.ok(btn, '权限档按钮缺失');
  btn.click();
  await waitFor(() => patches.length > 0);
  assert.deepEqual(patches[0], { defaultPermission: 'workspace-write' });
});

test('设置分区渲染路由与 agent 管理', async () => {
  const ex = loadModule().exports;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true, data: DASHBOARD }) });
  ex.openPanel();
  await waitFor(() => ex.state && ex.panel.children.length >= 3);
  clickTab(ex, 2);
  const text = firstNestedText(ex.panel.children[2]);
  assert.ok(text.includes('默认派发路由'), '路由卡缺失');
  assert.ok(text.includes('Codex ACP'), '默认 Agent 选项缺失');
  assert.ok(text.includes('+ 注册外部 Agent'), '注册按钮缺失');
  assert.ok(text.includes('编辑'), '编辑按钮缺失');
  assert.ok(text.includes('未安装'), 'Gemini 状态缺失');
  assert.ok(text.includes('cmd: gemini -p'), 'agent 命令行缺失');
  assert.ok(text.includes('已禁用'), '禁用态按钮缺失');
  // builtin agent 无删除按钮
  const del = findAll(ex.panel, (n) => n.attrs.get('data-action') === 'delete-agent');
  assert.equal(del.length, 0, '内置 agent 不应显示删除按钮');
});

test('Agent 表单打开、编辑、保存与删除（preset 填充 + 参数模板）', async () => {
  const ex = loadModule().exports;
  const saves = [];
  const deletes = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.method === 'commander.dashboard.get') {
      // 模拟持久化：保存过 agent 后，刷新返回的数据要包含它，删除按钮才会出现
      const agents = saves.length ? [...AGENTS, saves[saves.length - 1].agent] : AGENTS;
      return { ok: true, json: async () => ({ ok: true, data: { ...DASHBOARD, agents } }) };
    }
    if (body.method === 'commander.presets.list') {
      return {
        ok: true,
        json: async () => ({
          ok: true,
          data: [
            {
              id: 'my-pres',
              name: 'My Agent Preset',
              protocol: 'cli',
              command: 'my-agent',
              args: [],
              cliOptions: { promptVia: 'arg', outputFormat: 'ndjson', ndjsonDialect: 'dsh', argsTemplate: ['-p', '{{prompt}}'] }
            }
          ]
        })
      };
    }
    if (body.method === 'commander.agents.save') {
      saves.push(body);
      // 模拟持久化：刷新后的面板数据包含刚保存的 agent，删除按钮才会出现
      return {
        ok: true,
        json: async () => ({ ok: true, data: { ...DASHBOARD, agents: [...AGENTS, body.agent] } })
      };
    }
    if (body.method === 'commander.agents.delete') {
      deletes.push(body);
      return { ok: true, json: async () => ({ ok: true, data: DASHBOARD }) };
    }
    return { ok: true, json: async () => ({ ok: false, error: 'Unknown method ' + body.method }) };
  };
  ex.openPanel();
  await waitFor(() => ex.state && ex.panel.children.length >= 3);
  clickTab(ex, 2);
  const open = clickByAction(ex, 'open-agent-form');
  assert.ok(open, '注册按钮缺失');
  const form = findFirst(ex.panel, (n) => n.attrs.has('data-ag-cmd-agent-form'));
  assert.ok(form, 'agent 表单缺失');
  // 通过 prefill 填充 preset
  const presetSel = findFirst(ex.panel, (n) => n.className.includes('ag-cmd-agent-preset'));
  assert.ok(presetSel, '预设下拉缺失');
  presetSel.value = 'my-pres';
  presetSel.dispatchEvent({ type: 'change' });
  const getVal = (sel) => findFirst(ex.panel, (n) => n.className.includes(sel)).value;
  assert.equal(getVal('ag-cmd-agent-command'), 'my-agent', 'preset 应填充 command');
  assert.equal(getVal('ag-cmd-agent-args-template'), '-p {{prompt}}', 'preset 应填充参数模板');
  assert.equal(firstNestedText(ex.panel).includes('CLI'), true, '协议应为 cli');
  // 手动填写必填项并保存
  const setVal = (sel, val) => {
    const node = findFirst(ex.panel, (n) => n.className.includes(sel));
    node.value = val;
  };
  setVal('ag-cmd-agent-id', 'my-agent');
  setVal('ag-cmd-agent-name', 'My Agent');
  setVal('ag-cmd-agent-command', 'my-agent');
  const saveBtn = clickByAction(ex, 'save-agent');
  assert.ok(saveBtn, '保存按钮缺失');
  saveBtn.click();
  await waitFor(() => saves.length > 0);
  assert.equal(saves[0].agent.id, 'my-agent');
  assert.equal(saves[0].agent.protocol, 'cli');
  assert.deepEqual(saves[0].agent.cliOptions.argsTemplate, ['-p', '{{prompt}}']);
  assert.equal(saves[0].agent.cliOptions.promptVia, 'arg');
  assert.equal(saves[0].agent.cliOptions.outputFormat, 'ndjson');
  // 删除（等保存后的 refreshState 完成，state.agents 包含新 agent）
  await waitFor(() => (ex.state?.agents || []).some((a) => a.id === 'my-agent'));
  const delBtn = clickByAction(ex, 'delete-agent');
  assert.ok(delBtn, '删除按钮缺失');
  delBtn.click();
  await waitFor(() => deletes.length > 0);
  assert.equal(deletes[0].id, 'my-agent');
});

test('agent save 表单校验（必填缺失时提示不发送）', async () => {
  const ex = loadModule().exports;
  const toasts = ex.toastLog;
  let saveCalls = 0;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.method === 'commander.dashboard.get') return { ok: true, json: async () => ({ ok: true, data: DASHBOARD }) };
    if (body.method === 'commander.agents.save') {
      saveCalls++;
      return { ok: true, json: async () => ({ ok: true, data: DASHBOARD }) };
    }
    return { ok: true, json: async () => ({ ok: false, error: 'Unknown method ' + body.method }) };
  };
  ex.openPanel();
  await waitFor(() => ex.state && ex.panel.children.length >= 3);
  clickTab(ex, 2);
  clickByAction(ex, 'open-agent-form');
  const saveBtn = clickByAction(ex, 'save-agent');
  saveBtn.click();
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(/必填/.test(toasts[0]?.[0] || ''), `应提示必填: ${toasts[0]?.[0]}`);
  assert.equal(saveCalls, 0, '必填缺失时不应发送 RPC');
});

test('派发表单 dispatch-submit 流程与校验', async () => {
  const ex = loadModule().exports;
  const toasts = ex.toastLog;
  const dispatches = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.method === 'commander.dashboard.get') return { ok: true, json: async () => ({ ok: true, data: DASHBOARD }) };
    if (body.method === 'commander.task.dispatch') {
      dispatches.push(body);
      return { ok: true, json: async () => ({ ok: true, data: { ...TASK, taskId: 't-new', status: 'queued' } }) };
    }
    return { ok: true, json: async () => ({ ok: false, error: 'Unknown method ' + body.method }) };
  };
  ex.openPanel();
  await waitFor(() => ex.state && ex.panel.children.length >= 3);
  const submit = clickByAction(ex, 'dispatch-submit');
  assert.ok(submit, '派发按钮缺失');
  // 空 prompt 校验
  submit.click();
  await waitFor(() => toasts.length > 0);
  assert.ok(/指令/.test(toasts[0][0]), `应提示指令: ${toasts[0][0]}`);
  assert.equal(dispatches.length, 0, '空指令不应发送');
  // 正常派发
  const prompt = findFirst(ex.panel, (n) => n.className.includes('ag-cmd-dispatch-prompt'));
  prompt.value = '修复 commander 面板的测试';
  const cwd = findFirst(ex.panel, (n) => n.className.includes('ag-cmd-dispatch-cwd'));
  cwd.value = 'C:/repo';
  const agent = findFirst(ex.panel, (n) => n.className.includes('ag-cmd-dispatch-agent'));
  agent.value = 'codex-acp';
  const model = findFirst(ex.panel, (n) => n.className.includes('ag-cmd-dispatch-model'));
  model.value = 'o3';
  const reasoning = findFirst(ex.panel, (n) => n.className.includes('ag-cmd-dispatch-reasoning'));
  reasoning.value = 'low';
  const isolation = findFirst(ex.panel, (n) => n.className.includes('ag-cmd-dispatch-isolation'));
  isolation.value = 'worktree';
  submit.click();
  await waitFor(() => dispatches.length > 0);
  assert.equal(dispatches[0].input.prompt, '修复 commander 面板的测试');
  assert.equal(dispatches[0].input.cwd, 'C:/repo');
  assert.equal(dispatches[0].input.agentId, 'codex-acp');
  assert.equal(dispatches[0].input.model, 'o3');
  assert.equal(dispatches[0].input.reasoningEffort, 'low');
  assert.equal(dispatches[0].input.isolation, 'worktree');
});

test('RPC 失败错误 toast', async () => {
  const ex = loadModule().exports;
  const toasts = ex.toastLog;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: false, error: 'Commander engine crashed' }) });
  ex.openPanel();
  await waitFor(() => ex.loadError || toasts.length > 0);
  assert.ok(/Commander engine crashed/.test(ex.loadError || ''), `loadError 应有信息: ${ex.loadError}`);
  // 空态提示 + 重试按钮
  const text = firstNestedText(ex.panel);
  assert.ok(/无法连接/.test(text), `空态提示缺失: ${text}`);
  const retry = findAll(ex.panel, (n) => n.attrs.get('data-action') === 'retry');
  assert.equal(retry.length, 1, '重试按钮缺失');
});

test('轮询 task.status 更新徽标（面板收起时）', async () => {
  const ex = loadModule().exports;
  let statusCalls = 0;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.method === 'commander.task.status') {
      statusCalls++;
      return { ok: true, json: async () => ({ ok: true, data: { tasks: [TASK], pendingApprovals: [APPROVAL], serverTime: fakeNow } }) };
    }
    return { ok: true, json: async () => ({ ok: false, error: 'Unknown method ' + body.method }) };
  };
  ex.ensureLauncher();
  ex.updateBadge({ pendingApprovals: [] });
  await ex.pollTick();
  assert.ok(statusCalls >= 1, `轮询应调用 task.status，实际 ${statusCalls}`);
  const badge = ex.launcher.querySelector('.ag-cmd-badge');
  assert.equal(badge.textContent, '1', '轮询后徽标应为 1');
  assert.equal(badge.attrs.get('data-active'), '1');
});

test('RPC 错误时错误 toast 通道', async () => {
  const ex = loadModule().exports;
  const toasts = ex.toastLog;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.method === 'commander.dashboard.get') return { ok: true, json: async () => ({ ok: true, data: DASHBOARD }) };
    return { ok: true, json: async () => ({ ok: false, error: 'bridge down' }) };
  };
  ex.openPanel();
  await waitFor(() => ex.state && ex.panel.children.length >= 3);
  const btn = clickByAction(ex, 'cancel-task');
  assert.ok(btn, '停止按钮缺失');
  btn.click();
  await waitFor(() => toasts.length > 0);
  assert.equal(toasts[0][1], 'error');
  assert.ok(/bridge down/.test(toasts[0][0]), `toast 应带错误信息: ${toasts[0][0]}`);
});

test('纯函数：escapeHtml / statusBadgeClass / toFileUri / formatDuration', () => {
  const ex = loadModule().exports;
  assert.equal(ex.escapeHtml('<b>&"'), '&lt;b&gt;&amp;&quot;');
  assert.equal(ex.statusBadgeClass('completed'), 'ag-cmd-badge is-ok');
  assert.equal(ex.statusBadgeClass('failed'), 'ag-cmd-badge is-danger');
  assert.equal(ex.statusBadgeClass('waiting_approval'), 'ag-cmd-badge is-warn');
  assert.equal(ex.statusLabel('completed'), '已完成');
  assert.equal(ex.toFileUri('C:\\repo\\src\\a.js'), 'file:///C:/repo/src/a.js');
  assert.equal(ex.toFileUri('/repo/src/a.js'), 'file:///repo/src/a.js');
  assert.equal(ex.formatDuration(65000), '1m 5s');
  assert.equal(ex.formatDuration(1200), '1s');
});

test('teardown 清理 launcher / panel / modal / 定时器', async () => {
  const ex = loadModule().exports;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true, data: DASHBOARD }) });
  ex.openPanel();
  await waitFor(() => ex.state && ex.panel.children.length >= 3);
  assert.ok(ex.launcher, 'launcher 应存在');
  assert.ok(ex.panel, 'panel 应存在');
  ex.teardown();
  assert.equal(ex.launcher, null, 'teardown 后 launcher 应清空');
  assert.equal(ex.panel, null, 'teardown 后 panel 应清空');
  assert.equal(ex.modal, null, 'teardown 后 modal 应清空');
});
