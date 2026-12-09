/**
 * 幽林深色 · Agent Commander 面板
 *
 * 1:1 移植上游 agent-commander MCP App 面板（Workers / 待审批 / 设置）。
 * 数据经皮肤 daemon file-bridge 的 commander.* RPC 通信，零宿主内依赖。
 */
(function (ctx) {
  'use strict';

  try {
    if (typeof window.__agForestCommanderTeardown === 'function') {
      window.__agForestCommanderTeardown();
    }
  } catch (e) {}

  const LAUNCHER_ID = 'ag-cmd-launcher';
  const PANEL_ID = 'ag-cmd-panel';
  const TOAST_ID = 'ag-cmd-toast';
  const MODAL_ID = 'ag-cmd-diff-backdrop';
  const POLL_ACTIVE_MS = 2000;
  const POLL_IDLE_MS = 20000;
  const ENHANCE_MS = 3000;
  const ACTIVE_STATUSES = ['running', 'waiting_approval', 'queued'];
  const TIERS = [
    { id: 'read-only', label: '只读' },
    { id: 'workspace-write', label: '工作区写入' },
    { id: 'full-access', label: '完全权限' }
  ];
  const STATUS_LABELS = {
    running: '运行中',
    waiting_approval: '待审批',
    completed: '已完成',
    failed: '失败',
    cancelled: '已取消',
    queued: '排队中'
  };
  const TOOL_STATUS_LABELS = {
    in_progress: '进行中',
    completed: '已完成',
    failed: '失败',
    waiting_approval: '待审批'
  };
  const LAUNCHER_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3.2"/><path d="M12 3.5v2.2M12 18.3v2.2M3.5 12h2.2M18.3 12h2.2"/><path d="M6.2 6.2l1.5 1.5M16.3 16.3l1.5 1.5M17.8 6.2l-1.5 1.5M7.7 16.3l-1.5 1.5"/></svg>';

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) =>
      ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '"' ? '&quot;' : '&#39;'
    );
  }

  function formatDuration(ms) {
    if (!Number.isFinite(ms) || ms < 0) return '';
    if (ms < 1000) return `${Math.round(ms)}ms`;
    const sec = Math.floor(ms / 1000);
    if (sec < 60) return `${sec}s`;
    const min = Math.floor(sec / 60);
    return `${min}m ${sec % 60}s`;
  }

  function statusBadgeClass(status) {
    if (status === 'completed' || status === 'merged') return 'ag-cmd-badge is-ok';
    if (status === 'waiting_approval' || status === 'conflict' || status === 'in_progress') {
      return 'ag-cmd-badge is-warn';
    }
    if (status === 'failed' || status === 'cancelled' || status === 'discarded') {
      return 'ag-cmd-badge is-danger';
    }
    return 'ag-cmd-badge is-info';
  }

  function statusLabel(status) {
    return STATUS_LABELS[status] || status || '';
  }

  function toolStatusLabel(status) {
    return TOOL_STATUS_LABELS[status] || status || '';
  }

  function toFileUri(filePath) {
    const normalized = String(filePath || '').replace(/\\/g, '/');
    if (/^[a-zA-Z]:\//.test(normalized)) return `file:///${normalized}`;
    return `file://${normalized.startsWith('/') ? '' : '/'}${normalized}`;
  }

  // ------------------------------------------------------------- state

  let state = null; // DashboardState
  let loadError = '';
  let activeTab = 'workers'; // workers | approvals | settings
  let busyAction = false;
  let disposed = false;
  let pollTimer = null;
  let enhanceTimer = null;
  let toastTimer = null;
  let launcherEl = null;
  let panelEl = null;
  let modalEl = null;
  let diffState = null; // { taskId, file, maxChars, data }
  let showAgentForm = false;
  let editingAgentId = '';
  let presets = [];
  let refreshInflight = false;

  // ------------------------------------------------------------- rpc

  function rpcCall(method, extra = {}, timeoutMs = 60000) {
    const config = window.__AG_FOREST_FILE_BRIDGE__;
    if (!config?.port || !config?.token) {
      return Promise.reject(new Error('皮肤 daemon 不可用（file-bridge 未连接）'));
    }
    const abort = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = abort ? setTimeout(() => abort.abort(), timeoutMs) : null;
    return fetch(`http://127.0.0.1:${config.port}/rpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ag-forest-token': config.token },
      body: JSON.stringify({ method, ...extra }),
      signal: abort?.signal
    })
      .then(async (response) => {
        const payload = await response.json().catch(() => null);
        if (!response.ok || payload?.ok === false) {
          throw new Error(payload?.error || `HTTP ${response.status}`);
        }
        return payload?.data !== undefined ? payload.data : payload;
      })
      .finally(() => {
        if (timer) clearTimeout(timer);
      });
  }

  function cmdRpc(method, extra = {}, timeoutMs) {
    return rpcCall(`commander.${method}`, extra, timeoutMs);
  }

  function defaultCwd() {
    try {
      return window.__agForestNativeBridge?.getWorkspaceInfo?.()?.workspaceUris?.[0] || '';
    } catch (e) {
      return '';
    }
  }

  // ------------------------------------------------------------- toast

  const toastLog = []; // 环形记录最近 toast，供测试与调试观察
  function showToast(message, tone = 'error') {
    toastLog.push([message, tone]);
    if (toastLog.length > 20) toastLog.splice(0, toastLog.length - 20);
    if (!document.body) return;
    let node = document.getElementById(TOAST_ID);
    if (!node) {
      node = el('div', 'ag-cmd-toast');
      node.id = TOAST_ID;
      node.setAttribute('role', 'status');
      node.setAttribute('data-ag-plugin-ui', '1');
      node.setAttribute('data-ag-no-i18n', '1');
      document.body.appendChild(node);
    }
    node.setAttribute('data-tone', tone);
    node.textContent = message;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastTimer = null;
      node?.remove?.();
    }, tone === 'error' ? 5200 : 2400);
  }

  // ------------------------------------------------------------- dom helpers

  function el(tag, cls, html) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (html != null) node.innerHTML = html;
    return node;
  }

  function btn(cls, label, action, ds = {}, opts = {}) {
    const node = el('button', cls, typeof label === 'string' && !opts.html ? escapeHtml(label) : label);
    node.type = 'button';
    if (opts.title) node.title = opts.title;
    if (action) {
      node.setAttribute('data-action', action);
      for (const [key, value] of Object.entries(ds)) {
        node.setAttribute(`data-${key}`, String(value ?? ''));
      }
      node.disabled = Boolean(busyAction);
      node.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        void handleAction(action, node.dataset, node);
      });
    }
    return node;
  }

  function mkOption(value, label, selected) {
    const option = el('option', '', escapeHtml(label));
    option.value = value;
    if (selected) option.selected = true;
    return option;
  }

  function mkSelect(cls, options, value) {
    const select = el('select', cls);
    for (const option of options) select.appendChild(mkOption(option.value, option.label, option.value === value));
    select.value = value ?? '';
    return select;
  }

  function textInput(cls, value, placeholder, readonly) {
    const input = el('input', cls);
    input.type = 'text';
    if (value != null) input.value = value;
    if (placeholder) input.placeholder = placeholder;
    if (readonly) input.readOnly = true;
    return input;
  }

  function field(labelText, control) {
    const wrap = el('div', 'ag-cmd-field');
    wrap.appendChild(el('label', 'ag-cmd-label', escapeHtml(labelText)));
    wrap.appendChild(control);
    return wrap;
  }

  function detailsBlock(summaryText, preText, summaryCls) {
    const details = el('details');
    details.appendChild(el('summary', summaryCls || 'ag-cmd-muted', escapeHtml(summaryText)));
    details.appendChild(el('pre', 'ag-cmd-pre', escapeHtml(preText)));
    return details;
  }

  // ------------------------------------------------------------- launcher & badge

  // 锚点：宿主侧栏底部的用户设置入口。宿主在该槽位会互换两种形态：
  // 「系统设置」文字行或用户资料卡片（含邮箱文本）。按文本 + 左下角位置
  // 双重过滤，避免误匹配弹窗里的同名元素；找不到时回退默认固定位置。
  function findSettingsAnchorRect() {
    if (typeof document?.querySelectorAll !== 'function') return null;
    const buttons = document.querySelectorAll('button');
    for (const b of buttons) {
      const text = String(b.textContent || '').replace(/\s+/g, ' ').trim();
      const isSettingsRow = /^(系统设置|设置|Settings)$/.test(text);
      const isAccountCard = /[\w.+-]+@[\w-]+\.[\w.-]+/.test(text) && text.length > 16;
      if (!isSettingsRow && !isAccountCard) continue;
      if (typeof b.getBoundingClientRect !== 'function') continue;
      const r = b.getBoundingClientRect();
      const vh = (typeof window !== 'undefined' && window.innerHeight) || 0;
      if (r.left >= 0 && r.left < 380 && r.right < 420 && r.bottom > vh - 160 && r.width > 40) return r;
    }
    return null;
  }

  function positionLauncher() {
    if (!launcherEl) return;
    const anchor = findSettingsAnchorRect();
    if (anchor) {
      // 放到设置行内部右端（悬浮在行按钮之上，不挤占布局），竖直居中。
      launcherEl.setAttribute('data-anchored', '1');
      const w = launcherEl.offsetWidth || 62;
      const h = launcherEl.offsetHeight || 32;
      launcherEl.style.left = Math.round(anchor.right - 8 - w) + 'px';
      launcherEl.style.top = Math.round(anchor.top + (anchor.height - h) / 2) + 'px';
      launcherEl.style.bottom = 'auto';
    } else {
      launcherEl.removeAttribute('data-anchored');
      launcherEl.style.left = '';
      launcherEl.style.top = '';
      launcherEl.style.bottom = '';
    }
  }

  function ensureLauncher() {
    if (disposed) return;
    if (launcherEl?.isConnected) {
      positionLauncher();
      return;
    }
    launcherEl = el('button', 'ag-cmd-launcher');
    const icon = el('span', '', LAUNCHER_SVG);
    icon.setAttribute('aria-hidden', 'true');
    launcherEl.appendChild(icon);
    const badge = el('span', 'ag-cmd-badge');
    badge.setAttribute('data-active', '0');
    launcherEl.appendChild(badge);
    launcherEl.id = LAUNCHER_ID;
    launcherEl.type = 'button';
    launcherEl.setAttribute('data-ag-plugin-ui', '1');
    launcherEl.setAttribute('data-ag-no-i18n', '1');
    launcherEl.setAttribute('aria-label', '打开 Agent Commander 面板');
    launcherEl.title = 'Agent Commander';
    launcherEl.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      togglePanel();
    });
    document.body?.appendChild(launcherEl);
    positionLauncher();
  }

  function updateBadge(data) {
    const count = Array.isArray(data?.pendingApprovals) ? data.pendingApprovals.length : 0;
    const badge = launcherEl?.querySelector?.('.ag-cmd-badge');
    if (!badge) return;
    badge.textContent = count > 0 ? String(count) : '';
    badge.setAttribute('data-active', count > 0 ? '1' : '0');
    badge.setAttribute('aria-label', count > 0 ? `${count} 条待审批` : '');
  }

  // ------------------------------------------------------------- panel shell

  function isPanelOpen() {
    return Boolean(panelEl?.isConnected);
  }

  function togglePanel() {
    if (isPanelOpen()) closePanel();
    else openPanel();
  }

  function openPanel() {
    if (disposed) return;
    ensureLauncher();
    if (!panelEl?.isConnected) {
      panelEl = el('div', 'ag-cmd-panel');
      panelEl.id = PANEL_ID;
      panelEl.setAttribute('data-ag-plugin-ui', '1');
      panelEl.setAttribute('data-ag-no-i18n', '1');
      panelEl.setAttribute('role', 'dialog');
      panelEl.setAttribute('aria-label', 'Agent Commander');
      document.body?.appendChild(panelEl);
    }
    renderPanel();
    schedulePoll();
    void refreshState(false);
  }

  function closePanel() {
    panelEl?.remove?.();
    panelEl = null;
    closeModal();
    showAgentForm = false;
    editingAgentId = '';
    activeTab = 'workers';
    schedulePoll();
  }

  function formInterference() {
    // 表单输入或 Diff 弹窗打开期间暂停面板重绘，避免轮询打断用户操作。
    if (showAgentForm || diffState) return true;
    const active = document.activeElement;
    if (active?.isConnected && panelEl?.contains?.(active) && /^(INPUT|TEXTAREA|SELECT)$/.test(String(active.tagName || ''))) {
      return true;
    }
    return false;
  }

  function renderPanel(force) {
    if (!panelEl?.isConnected) return;
    // force：主动开关表单/弹窗时需要立即重绘，绕过干扰守卫（守卫是为轮询保用户输入设计的）
    if (!force && formInterference()) return;
    panelEl.innerHTML = '';
    if (!state) {
      if (loadError) {
        panelEl.appendChild(el('div', 'ag-cmd-empty is-error', `无法连接 Agent Commander daemon：${escapeHtml(loadError)}`));
        panelEl.appendChild(el('div', 'ag-cmd-empty-hint', '请确认皮肤 daemon 正在运行，然后重试。'));
        panelEl.appendChild(btn('ag-cmd-btn is-primary', '重试', 'retry'));
      } else {
        panelEl.appendChild(el('div', 'ag-cmd-empty', '正在连接 Agent Commander 服务...'));
      }
      return;
    }
    panelEl.appendChild(buildHeader());
    panelEl.appendChild(buildTabs());
    if (activeTab === 'approvals') panelEl.appendChild(buildApprovals());
    else if (activeTab === 'settings') panelEl.appendChild(buildSettings());
    else panelEl.appendChild(buildWorkers());
  }

  function buildHeader() {
    const header = el('div', 'ag-cmd-header');
    const top = el('div', 'ag-cmd-header-top');
    const brand = el('div', 'ag-cmd-brand');
    brand.appendChild(el('span', 'ag-cmd-brand-title', 'Agent Commander'));
    brand.appendChild(
      el(
        'span',
        `ag-cmd-badge-md ${state.settings.commanderEnabled ? 'is-ok' : 'is-warn'}`,
        state.settings.commanderEnabled ? '指挥模式开启' : '指挥模式暂停'
      )
    );
    top.appendChild(brand);

    const group = el('div', 'ag-cmd-control-group');
    group.appendChild(
      btn(
        'ag-cmd-toggle',
        `<span class="ag-cmd-dot${state.settings.commanderEnabled ? ' is-on' : ''}"></span><span>${
          state.settings.commanderEnabled ? '停用指挥' : '启用指挥'
        }</span>`,
        'toggle-commander',
        {},
        { html: true }
      )
    );
    group.appendChild(btn('ag-cmd-btn is-sm', '刷新探测', 'refresh', {}, { title: '重新探测全部外部 Agent 状态' }));
    group.appendChild(btn('ag-cmd-btn is-sm', '关闭', 'close-panel'));
    top.appendChild(group);
    header.appendChild(top);

    const controls = el('div', 'ag-cmd-controls');
    const tierLabel = el('span', 'ag-cmd-label', '默认权限:');
    controls.appendChild(tierLabel);
    const seg = el('div', 'ag-cmd-segmented');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', '默认权限等级');
    for (const tier of TIERS) {
      seg.appendChild(
        btn(`ag-cmd-seg-btn${state.settings.defaultPermission === tier.id ? ' is-active' : ''}`, tier.label, 'set-tier', { tier: tier.id })
      );
    }
    controls.appendChild(seg);
    controls.appendChild(
      btn(
        'ag-cmd-toggle',
        `<span class="ag-cmd-dot${state.settings.autoWorktree ? ' is-on' : ''}"></span><span>自动 Worktree 隔离</span>`,
        'toggle-worktree',
        {},
        { html: true, title: '并行写入任务自动创建独立 Git Worktree 隔离分支' }
      )
    );
    header.appendChild(controls);
    return header;
  }

  function buildTabs() {
    const tabs = el('nav', 'ag-cmd-tabs');
    const defs = [
      ['workers', `运行看板 (${(state.tasks || []).length})`],
      ['approvals', `待审批 (${(state.pendingApprovals || []).length})`],
      ['settings', '设置']
    ];
    for (const [id, label] of defs) {
      tabs.appendChild(btn(`ag-cmd-tab${activeTab === id ? ' is-active' : ''}`, label, 'tab', { tab: id }));
    }
    return tabs;
  }

  // ------------------------------------------------------------- actions

  async function withBusy(fn, onError) {
    if (busyAction || disposed) return;
    busyAction = true;
    renderPanel();
    try {
      await fn();
    } catch (err) {
      if (disposed) return;
      if (onError) onError(err);
      else showToast(String(err?.message || err));
    } finally {
      if (!disposed) {
        busyAction = false;
        renderPanel();
      }
    }
  }

  function applySettings(next) {
    if (next && typeof next === 'object' && next.agents) {
      state = { ...state, settings: next };
    }
    renderPanel();
  }

  async function saveSettingsPatch(patch) {
    const next = await cmdRpc('permissions.settings', { patch });
    applySettings(next);
    return next;
  }

  async function refreshState(forceProbe = false) {
    if (disposed || refreshInflight) return;
    refreshInflight = true;
    try {
      const data = await cmdRpc('dashboard.get', {
        cwd: defaultCwd() || undefined,
        tab: activeTab,
        force: forceProbe === true
      });
      if (disposed) return;
      if (data) {
        state = data;
        loadError = '';
        if (!presets.length) void loadPresets();
        renderPanel();
        updateBadge(data);
      }
    } catch (err) {
      if (disposed) return;
      loadError = String(err?.message || err);
      if (!state) renderPanel();
    } finally {
      refreshInflight = false;
    }
  }

  async function loadPresets() {
    try {
      const list = await cmdRpc('presets.list');
      presets = Array.isArray(list) ? list : [];
    } catch (e) {
      presets = [];
    }
    if (showAgentForm && isPanelOpen()) renderPanel();
  }

  async function handleAction(action, ds, target) {
    const id = ds?.id || '';
    switch (action) {
      case 'tab': {
        activeTab = ds?.tab || 'workers';
        showAgentForm = false;
        editingAgentId = '';
        renderPanel();
        return;
      }
      case 'close-panel':
        closePanel();
        return;
      case 'retry':
        await withBusy(() => refreshState(true));
        return;
      case 'refresh':
        await withBusy(async () => {
          await refreshState(true);
          showToast('已完成外部 Agent 实时探测', 'ok');
        });
        return;
      case 'toggle-commander': {
        if (!state) return;
        await withBusy(async () => {
          await saveSettingsPatch({ commanderEnabled: !state.settings.commanderEnabled });
        });
        return;
      }
      case 'set-tier': {
        if (!state || !ds?.tier) return;
        await withBusy(async () => {
          await saveSettingsPatch({ defaultPermission: ds.tier });
          showToast(`默认权限已切换为 ${ds.tier}`, 'ok');
        });
        return;
      }
      case 'toggle-worktree': {
        if (!state) return;
        await withBusy(async () => {
          await saveSettingsPatch({ autoWorktree: !state.settings.autoWorktree });
        });
        return;
      }
      case 'approve':
      case 'deny': {
        await withBusy(
          async () => {
            const decision = action === 'approve' ? 'allow' : 'deny';
            const res = await cmdRpc('approval.resolve', { approvalId: id, decision });
            await refreshState(false);
            if (res?.alreadyResolved) showToast('该审批已被处理过（幂等确认）', 'ok');
            else showToast(decision === 'allow' ? `已允许 ${id}` : `已拒绝 ${id}`, 'ok');
          },
          (err) => {
            const message = String(err?.message || err);
            showToast(/already|resolved|处理/i.test(message) ? '该审批已被处理，无需重复操作' : message);
          }
        );
        return;
      }
      case 'cancel-task':
        await withBusy(async () => {
          await cmdRpc('task.cancel', { taskId: id });
          await refreshState(false);
          showToast(`已请求停止任务 ${id}`, 'ok');
        });
        return;
      case 'view-diff':
        await openDiff(id, { file: '', maxChars: 16000 });
        return;
      case 'close-diff':
        closeModal();
        return;
      case 'merge-task': {
        if (!state) return;
        const strategy = target?.closest?.('.ag-cmd-card')?.querySelector?.('.ag-cmd-merge-strategy')?.value || 'apply';
        await withBusy(async () => {
          const res = await cmdRpc('task.merge', { taskId: id, strategy });
          await refreshState(false);
          if (res?.merged) showToast(res.note || '已合并到主工作区', 'ok');
          else showToast(res?.error || '合并发生冲突，已保留 Worktree 现场');
        });
        return;
      }
      case 'discard-task': {
        if (typeof window.confirm === 'function' && !window.confirm(`丢弃任务 ${id} 的全部变更？该操作会删除其 Worktree 且不可恢复。`)) {
          return;
        }
        await withBusy(async () => {
          await cmdRpc('task.discard', { taskId: id });
          await refreshState(false);
          showToast(`已清理任务 ${id} 的 Worktree`, 'ok');
        });
        return;
      }
      case 'open-file': {
        const path = ds?.path;
        if (!path) return;
        rpcCall('file.open', { uri: toFileUri(path) })
          .then(() => showToast('已请求打开文件', 'ok'))
          .catch((err) => showToast(`打开文件失败: ${err?.message || err}`));
        return;
      }
      case 'open-agent-form':
        showAgentForm = true;
        editingAgentId = '';
        renderPanel(true);
        return;
      case 'edit-agent':
        showAgentForm = true;
        editingAgentId = id;
        renderPanel(true);
        return;
      case 'close-agent-form':
        showAgentForm = false;
        editingAgentId = '';
        renderPanel();
        return;
      case 'toggle-agent': {
        if (!state) return;
        const agent = (state.settings.agents || []).find((a) => a.id === id);
        if (!agent) return;
        await withBusy(async () => {
          await cmdRpc('agents.save', { agent: { ...agent, enabled: !agent.enabled } });
          await refreshState(false);
        });
        return;
      }
      case 'delete-agent': {
        if (typeof window.confirm === 'function' && !window.confirm(`删除自定义 Agent: ${id}？`)) return;
        await withBusy(async () => {
          await cmdRpc('agents.delete', { id });
          if (editingAgentId === id) {
            showAgentForm = false;
            editingAgentId = '';
          }
          await refreshState(false);
          showToast(`已删除自定义 Agent: ${id}`, 'ok');
        });
        return;
      }
      case 'save-agent': {
        const form = panelEl?.querySelector?.('[data-ag-cmd-agent-form]');
        if (!form) return;
        const payload = readAgentForm(form, state);
        if (!payload) return;
        await withBusy(async () => {
          await cmdRpc('agents.save', { agent: payload });
          showAgentForm = false;
          editingAgentId = '';
          await refreshState(false);
          showToast(`已保存 Agent: ${payload.id}`, 'ok');
        });
        return;
      }
      case 'dispatch-submit': {
        const form = panelEl?.querySelector?.('[data-ag-cmd-dispatch-form]');
        if (!form) return;
        const value = (sel) => form.querySelector?.(sel)?.value ?? '';
        const input = {
          prompt: value('.ag-cmd-dispatch-prompt').trim(),
          cwd: value('.ag-cmd-dispatch-cwd').trim(),
          agentId: value('.ag-cmd-dispatch-agent') || undefined,
          permission: value('.ag-cmd-dispatch-permission') || undefined
        };
        const model = value('.ag-cmd-dispatch-model');
        if (model) input.model = model;
        const reasoning = value('.ag-cmd-dispatch-reasoning');
        if (reasoning) input.reasoningEffort = reasoning;
        const isolation = value('.ag-cmd-dispatch-isolation');
        if (isolation && isolation !== 'auto') input.isolation = isolation;
        if (!input.prompt) {
          showToast('请先填写任务指令');
          return;
        }
        if (!input.cwd) {
          showToast('请填写工作目录');
          return;
        }
        await withBusy(async () => {
          const task = await cmdRpc('task.dispatch', { input });
          await refreshState(false);
          showToast(`已派发任务 ${task?.taskId || ''}`, 'ok');
        });
        return;
      }
    }
  }

  // ------------------------------------------------------------- workers tab

  function buildWorkers() {
    const wrap = el('div', 'ag-cmd-list');
    wrap.appendChild(buildAgentStrip());
    wrap.appendChild(buildDispatchForm());
    const tasks = state.tasks || [];
    if (!tasks.length) {
      wrap.appendChild(
        el(
          'div',
          'ag-cmd-empty',
          '暂无外部派发任务。在下方填写指令并派发，或先启用指挥模式后在主对话中提出编码、重构或测试需求；外部 Worker 的运行状态、工具流与 Diff 将在此处实时展示。'
        )
      );
    }
    for (const task of tasks) wrap.appendChild(renderTaskCard(task, state.serverTime));
    return wrap;
  }

  function buildAgentStrip() {
    const strip = el('div', 'ag-cmd-agent-strip');
    const agents = state.agents || [];
    if (!agents.length) {
      strip.appendChild(el('div', 'ag-cmd-empty', '未检测到任何外部 Agent 配置。'));
      return strip;
    }
    for (const agent of agents) {
      const card = el('div', 'ag-cmd-card ag-cmd-agent-mini');
      const row = el('div', 'ag-cmd-card-row');
      const left = el('div');
      left.appendChild(el('strong', '', escapeHtml(agent.name)));
      left.appendChild(el('span', 'ag-cmd-badge', escapeHtml(String(agent.protocol).toUpperCase())));
      const dotCls = !agent.installed ? 'is-off' : agent.connected ? 'is-on' : 'is-idle';
      left.appendChild(el('span', `ag-cmd-dot ${dotCls}`, ''));
      left.appendChild(el('span', 'ag-cmd-muted', !agent.installed ? '未安装' : agent.connected ? '已连接' : '已就绪'));
      if (agent.models?.length) left.appendChild(el('span', 'ag-cmd-badge', `${agent.models.length} 模型`));
      const pendingCount = (state.pendingApprovals || []).filter((a) => !agent.id || a.agentId === agent.id).length;
      if (pendingCount > 0) left.appendChild(el('span', 'ag-cmd-badge is-danger', `待审批 ${pendingCount}`));
      row.appendChild(left);
      card.appendChild(row);
      if (agent.probeError) {
        card.appendChild(el('div', 'ag-cmd-muted ag-cmd-danger-text', `探测错误: ${escapeHtml(agent.probeError)}`));
      }
      strip.appendChild(card);
    }
    return strip;
  }

  function fillAgentDependentSelects(agentId, modelSel, reasoningSel, currentModel, currentReasoning) {
    const agent = (state.agents || []).find((a) => a.id === agentId);
    const models = agent?.models || [];
    const reasoning = agent?.reasoningOptions || [];

    modelSel.innerHTML = '';
    modelSel.appendChild(mkOption('', '跟随目标 Agent 默认模型', !currentModel));
    const groups = new Map();
    for (const model of models) {
      const key = model.provider || '';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(model);
    }
    for (const [provider, items] of groups) {
      if (provider) {
        const group = el('optgroup');
        group.label = provider;
        for (const model of items) group.appendChild(mkOption(model.value, model.name, currentModel === model.value));
        modelSel.appendChild(group);
      } else {
        for (const model of items) modelSel.appendChild(mkOption(model.value, model.name, currentModel === model.value));
      }
    }
    modelSel.disabled = busyAction || models.length === 0;
    modelSel.value = currentModel ?? '';

    reasoningSel.innerHTML = '';
    reasoningSel.appendChild(mkOption('', '跟随模型默认', !currentReasoning));
    for (const option of reasoning) {
      reasoningSel.appendChild(mkOption(option.value, option.name, currentReasoning === option.value));
    }
    reasoningSel.disabled = busyAction || reasoning.length === 0;
    reasoningSel.value = currentReasoning ?? '';
  }

  function buildDispatchForm() {
    const card = el('div', 'ag-cmd-card');
    card.appendChild(el('div', 'ag-cmd-card-title', '派发新任务'));
    const form = el('form', 'ag-cmd-form');
    form.setAttribute('data-ag-cmd-dispatch-form', '1');

    const agentSel = mkSelect(
      'ag-cmd-dispatch-agent',
      (state.agents || []).map((a) => ({ value: a.id, label: a.name + (a.installed ? '' : ' (未检测到)') })),
      state.settings.defaultAgentId
    );
    agentSel.disabled = busyAction || !(state.agents || []).length;

    const cwdInput = textInput('ag-cmd-dispatch-cwd', defaultCwd(), '工作目录（绝对路径，默认取当前工作区）');
    const modelSel = el('select', 'ag-cmd-dispatch-model');
    const reasoningSel = el('select', 'ag-cmd-dispatch-reasoning');
    fillAgentDependentSelects(
      state.settings.defaultAgentId,
      modelSel,
      reasoningSel,
      state.settings.defaultModel || '',
      state.settings.defaultReasoningEffort || ''
    );
    modelSel.disabled = busyAction;
    reasoningSel.disabled = busyAction;
    agentSel.addEventListener('change', () => {
      fillAgentDependentSelects(agentSel.value, modelSel, reasoningSel, '', '');
    });

    const permSel = mkSelect('ag-cmd-dispatch-permission', TIERS, state.settings.defaultPermission);
    const isoSel = mkSelect(
      'ag-cmd-dispatch-isolation',
      [
        { value: 'auto', label: '跟随设置（自动 Worktree）' },
        { value: 'worktree', label: '强制 Worktree 隔离' },
        { value: 'none', label: '直接在工作区运行' }
      ],
      'auto'
    );

    const grid = el('div', 'ag-cmd-grid');
    grid.appendChild(field('外部 Agent', agentSel));
    grid.appendChild(field('工作目录', cwdInput));
    grid.appendChild(field('模型', modelSel));
    grid.appendChild(field('推理强度', reasoningSel));
    grid.appendChild(field('权限等级', permSel));
    grid.appendChild(field('隔离方式', isoSel));
    form.appendChild(grid);

    const prompt = el('textarea', 'ag-cmd-input ag-cmd-dispatch-prompt');
    prompt.rows = 4;
    prompt.placeholder = '任务指令（发送给外部 Agent 的完整需求，例如修复某测试并补充回归用例）';
    form.appendChild(field('任务指令', prompt));

    const footer = el('div', 'ag-cmd-control-group');
    footer.appendChild(btn('ag-cmd-btn is-primary', '派发任务', 'dispatch-submit'));
    form.appendChild(footer);
    card.appendChild(form);
    return card;
  }

  function renderTaskCard(task, now) {
    const card = el('article', 'ag-cmd-card');
    const row = el('div', 'ag-cmd-card-row');
    const left = el('div');
    left.appendChild(el('span', statusBadgeClass(task.status), statusLabel(task.status)));
    left.appendChild(el('strong', 'ag-cmd-card-title', escapeHtml(task.agentName)));
    left.appendChild(el('span', 'ag-cmd-badge', escapeHtml(task.permission)));
    if (task.worktree) {
      left.appendChild(el('span', 'ag-cmd-badge', `worktree:${escapeHtml(task.worktreeState || 'active')}`));
    }
    row.appendChild(left);
    row.appendChild(
      el(
        'div',
        'ag-cmd-muted ag-cmd-mono',
        `${escapeHtml(task.taskId)} · ${formatDuration((task.completedAt || now || Date.now()) - task.createdAt)}`
      )
    );
    card.appendChild(row);

    const promptText = task.prompt.length > 200 ? `${task.prompt.slice(0, 200)}...` : task.prompt;
    card.appendChild(el('div', 'ag-cmd-muted', escapeHtml(promptText)));
    card.appendChild(
      el(
        'div',
        'ag-cmd-muted ag-cmd-mono',
        `cwd: ${escapeHtml(task.effectiveCwd)}${task.model ? ` · model: ${escapeHtml(task.model)}` : ''}${
          task.sessionId ? ` · ses: ${escapeHtml(task.sessionId.slice(0, 12))}` : ''
        }`
      )
    );
    if (task.isolationFallbackReason) {
      card.appendChild(el('div', 'ag-cmd-muted', `ⓘ ${escapeHtml(task.isolationFallbackReason)}`));
    }

    const tools = (task.toolActivities || []).slice(-5);
    if (tools.length) {
      const list = el('div', 'ag-cmd-tools-list');
      for (const tool of tools) {
        const item = el('div', 'ag-cmd-tool-item');
        item.appendChild(el('span', 'ag-cmd-mono', escapeHtml(tool.title)));
        item.appendChild(el('span', statusBadgeClass(tool.status), toolStatusLabel(tool.status)));
        list.appendChild(item);
      }
      card.appendChild(list);
    }

    const changed = task.diffSummary?.changedFiles || [];
    if (changed.length) {
      const box = el('div');
      box.appendChild(el('div', 'ag-cmd-label', `变更文件 (${changed.length})`));
      const files = el('div', 'ag-cmd-files');
      const basePath = (task.worktree?.worktreePath || task.effectiveCwd).replace(/[\\/]$/, '');
      for (const file of changed.slice(0, 12)) {
        files.appendChild(
          btn(
            'ag-cmd-file-chip',
            `${(String(file.status)[0] || 'M').toUpperCase()} ${file.path}`,
            'open-file',
            { path: `${basePath}/${file.path}` },
            { title: '打开文件' }
          )
        );
      }
      box.appendChild(files);
      card.appendChild(box);
    }

    if (task.error) card.appendChild(el('pre', 'ag-cmd-pre ag-cmd-pre-error', escapeHtml(task.error)));

    if (task.outputText) {
      card.appendChild(detailsBlock(`查看输出摘要 (${task.outputText.length} 字符)`, task.outputText.slice(0, 4000)));
    }
    if (task.thoughtSummary) {
      card.appendChild(detailsBlock('查看思考摘要', task.thoughtSummary.slice(0, 2000), 'ag-cmd-muted'));
    }

    const controls = el('div', 'ag-cmd-control-group');
    const canStop = ACTIVE_STATUSES.includes(task.status);
    const canWorktreeAct =
      Boolean(task.worktree) && ['active', 'conflict'].includes(task.worktreeState || 'active') && !canStop;
    if (canStop) controls.appendChild(btn('ag-cmd-btn is-danger is-sm', '停止任务', 'cancel-task', { id: task.taskId }));
    if (task.worktree) controls.appendChild(btn('ag-cmd-btn is-sm', '查看 Diff', 'view-diff', { id: task.taskId }));
    if (canWorktreeAct) {
      const strategy = mkSelect(
        'ag-cmd-merge-strategy',
        [
          { value: 'apply', label: 'apply（直接套用）' },
          { value: 'merge_commit', label: 'merge_commit（合并提交）' }
        ],
        'apply'
      );
      strategy.setAttribute('aria-label', '合并策略');
      controls.appendChild(strategy);
      controls.appendChild(btn('ag-cmd-btn is-primary is-sm', '合并到主工作区', 'merge-task', { id: task.taskId }));
      controls.appendChild(btn('ag-cmd-btn is-sm', '丢弃', 'discard-task', { id: task.taskId }));
    }
    card.appendChild(controls);
    return card;
  }

  // ------------------------------------------------------------- approvals tab

  function buildApprovals() {
    const wrap = el('div', 'ag-cmd-list');
    const approvals = state.pendingApprovals || [];
    if (!approvals.length) {
      wrap.appendChild(el('div', 'ag-cmd-empty', '当前没有待审批请求。'));
      return wrap;
    }
    for (const approval of approvals) {
      const card = el('div', 'ag-cmd-card ag-cmd-approval');
      const head = el('div', 'ag-cmd-card-row');
      const left = el('div');
      left.appendChild(
        el('span', 'ag-cmd-badge is-danger', `待审批 · ${escapeHtml(String(approval.riskLevel).toUpperCase())}`)
      );
      left.appendChild(el('strong', '', escapeHtml(approval.toolName)));
      left.appendChild(
        el('span', 'ag-cmd-muted ag-cmd-mono', `${escapeHtml(approval.taskId)} / ${escapeHtml(approval.agentId)}`)
      );
      head.appendChild(left);
      const group = el('div', 'ag-cmd-control-group');
      group.appendChild(btn('ag-cmd-btn is-success is-sm', '允许一次', 'approve', { id: approval.approvalId }));
      group.appendChild(btn('ag-cmd-btn is-danger is-sm', '拒绝', 'deny', { id: approval.approvalId }));
      head.appendChild(group);
      card.appendChild(head);
      card.appendChild(el('div', 'ag-cmd-mono', escapeHtml(approval.summary)));
      card.appendChild(el('div', 'ag-cmd-muted', escapeHtml(approval.reason)));
      if (approval.rawInput !== undefined) {
        card.appendChild(detailsBlock('查看原始参数', JSON.stringify(approval.rawInput, null, 2)));
      }
      wrap.appendChild(card);
    }
    return wrap;
  }

  // ------------------------------------------------------------- settings tab

  function buildSettings() {
    const wrap = el('div', 'ag-cmd-list');
    const settings = state.settings;

    const routing = el('div', 'ag-cmd-card');
    const routingHead = el('div', 'ag-cmd-card-row');
    routingHead.appendChild(el('strong', '', '默认派发路由'));
    routingHead.appendChild(btn('ag-cmd-btn is-sm', '+ 注册外部 Agent', 'open-agent-form'));
    routing.appendChild(routingHead);

    const routingGrid = el('div', 'ag-cmd-grid');
    const agentSel = mkSelect(
      'ag-cmd-default-agent',
      (state.agents || []).map((a) => ({ value: a.id, label: a.name + (a.installed ? '' : ' (未检测到)') })),
      settings.defaultAgentId
    );
    agentSel.disabled = busyAction;
    agentSel.addEventListener('change', () => {
      void withBusy(() =>
        saveSettingsPatch({ defaultAgentId: agentSel.value, defaultModel: null, defaultReasoningEffort: null })
      );
    });
    routingGrid.appendChild(field('默认外部 Agent', agentSel));

    const modelSel = el('select', 'ag-cmd-default-model');
    const reasoningSel = el('select', 'ag-cmd-default-reasoning');
    fillAgentDependentSelects(settings.defaultAgentId, modelSel, reasoningSel, settings.defaultModel || '', settings.defaultReasoningEffort || '');
    modelSel.disabled = busyAction;
    reasoningSel.disabled = busyAction;
    modelSel.addEventListener('change', () => {
      void withBusy(() => saveSettingsPatch({ defaultModel: modelSel.value || null, defaultReasoningEffort: null }));
    });
    reasoningSel.addEventListener('change', () => {
      void withBusy(() => saveSettingsPatch({ defaultReasoningEffort: reasoningSel.value || null }));
    });
    routingGrid.appendChild(field('默认模型（由 Agent 实时读取）', modelSel));
    routingGrid.appendChild(field('默认推理强度', reasoningSel));
    routing.appendChild(routingGrid);
    wrap.appendChild(routing);

    if (showAgentForm) wrap.appendChild(buildAgentForm());

    for (const agent of state.agents || []) wrap.appendChild(buildAgentCard(agent));
    if (!(state.agents || []).length) {
      wrap.appendChild(el('div', 'ag-cmd-empty', '尚未注册任何外部 Agent，点击上方「+ 注册外部 Agent」或刷新探测。'));
    }
    return wrap;
  }

  function buildAgentCard(agent) {
    const card = el('div', 'ag-cmd-card');
    const row = el('div', 'ag-cmd-card-row');
    const left = el('div');
    left.appendChild(el('strong', '', escapeHtml(agent.name)));
    left.appendChild(el('span', 'ag-cmd-badge', escapeHtml(String(agent.protocol).toUpperCase())));
    const badgeCls = !agent.installed ? 'ag-cmd-badge' : agent.connected ? 'ag-cmd-badge is-ok' : 'ag-cmd-badge is-info';
    left.appendChild(el('span', badgeCls, !agent.installed ? '未安装' : agent.connected ? 'ACP 已连接' : '已就绪'));
    if (agent.models?.length) left.appendChild(el('span', 'ag-cmd-badge', `${agent.models.length} 模型`));
    for (const provider of [...new Set((agent.models || []).map((m) => m.provider).filter(Boolean))]) {
      left.appendChild(el('span', 'ag-cmd-badge is-info', escapeHtml(provider)));
    }
    row.appendChild(left);
    const group = el('div', 'ag-cmd-control-group');
    group.appendChild(
      btn('ag-cmd-btn is-sm', agent.enabled ? '已启用' : '已禁用', 'toggle-agent', { id: agent.id })
    );
    group.appendChild(btn('ag-cmd-btn is-sm', '编辑', 'edit-agent', { id: agent.id }));
    if (!agent.builtin) {
      group.appendChild(btn('ag-cmd-btn is-danger is-sm', '删除', 'delete-agent', { id: agent.id }));
    }
    row.appendChild(group);
    card.appendChild(row);

    card.appendChild(
      el(
        'div',
        'ag-cmd-muted ag-cmd-mono',
        `cmd: ${escapeHtml(agent.command)} ${escapeHtml((agent.args || []).join(' '))}${
          agent.fallbackCommands?.length ? ` (aliases: ${escapeHtml(agent.fallbackCommands.join(', '))})` : ''
        }${agent.resolvedExecutable ? ` -> ${escapeHtml(agent.resolvedExecutable)}` : ''}`
      )
    );
    if (agent.description) card.appendChild(el('div', 'ag-cmd-muted', escapeHtml(agent.description)));
    if (agent.id === 'dsh') {
      card.appendChild(
        el('div', 'ag-cmd-muted', 'ⓘ 自动同步 DSH Web/Desktop 的第三方 API 配置；在 DSH 新增接口后点击「刷新探测」即可加载。')
      );
    }
    if (agent.id === 'qoder-desktop') {
      card.appendChild(
        el(
          'div',
          'ag-cmd-muted',
          'ⓘ 自动发现本机 Qoder / Qoder CN 桌面端内置 ACP 运行时；首次使用需完成 Qoder CLI 登录或配置 QODER_PERSONAL_ACCESS_TOKEN。'
        )
      );
    }
    if (agent.id === 'qoder-cli') {
      card.appendChild(el('div', 'ag-cmd-muted', 'ⓘ 自动匹配系统 PATH 中的 qodercli / qoderclicn（--acp 模式）。'));
    }
    if (agent.probeError) {
      card.appendChild(el('div', 'ag-cmd-muted ag-cmd-danger-text', `探测错误: ${escapeHtml(agent.probeError)}`));
    }
    return card;
  }

  function applyPresetToForm(form, preset) {
    if (!preset) return;
    const set = (sel, value) => {
      const node = form.querySelector?.(sel);
      if (node) node.value = value ?? '';
    };
    set('.ag-cmd-agent-name', preset.name);
    set('.ag-cmd-agent-command', preset.command);
    set('.ag-cmd-agent-args', (preset.args || []).join(' '));
    set('.ag-cmd-agent-fallback', (preset.fallbackCommands || []).join(', '));
    const protocolSel = form.querySelector?.('.ag-cmd-agent-protocol');
    if (protocolSel) {
      protocolSel.value = preset.protocol || 'acp';
      protocolSel.dispatchEvent?.({ type: 'change' });
    }
    if (preset.protocol === 'cli' && preset.cliOptions) {
      set('.ag-cmd-agent-prompt-via', preset.cliOptions.promptVia || 'arg');
      set('.ag-cmd-agent-output-format', preset.cliOptions.outputFormat || 'text');
      set('.ag-cmd-agent-ndjson-dialect', preset.cliOptions.ndjsonDialect || 'dsh');
      set('.ag-cmd-agent-args-template', (preset.cliOptions.argsTemplate || []).join(' '));
      set('.ag-cmd-agent-resume-template', (preset.cliOptions.resumeArgsTemplate || []).join(' '));
    }
  }

  function buildAgentForm() {
    const editing = editingAgentId
      ? (state.settings.agents || []).find((a) => a.id === editingAgentId)
      : undefined;
    const cli = editing?.cliOptions || {};

    const card = el('div', 'ag-cmd-card is-accent');
    const head = el('div', 'ag-cmd-card-row');
    head.appendChild(
      el('strong', '', editing ? `编辑 Agent: ${escapeHtml(editing.id)}` : '注册自定义外部 Agent')
    );
    head.appendChild(btn('ag-cmd-btn is-sm', '取消', 'close-agent-form'));
    card.appendChild(head);

    const form = el('form', 'ag-cmd-form');
    form.setAttribute('data-ag-cmd-agent-form', '1');

    const grid = el('div', 'ag-cmd-grid');
    if (!editing) {
      const presetSel = el('select', 'ag-cmd-select ag-cmd-agent-preset');
      presetSel.setAttribute('aria-label', '从内置预设填充');
      presetSel.appendChild(mkOption('', '从内置预设填充（不填 ID）…', true));
      for (const preset of presets) presetSel.appendChild(mkOption(preset.id, preset.name || preset.id, false));
      presetSel.addEventListener('change', () => {
        applyPresetToForm(form, presets.find((p) => p.id === presetSel.value));
        presetSel.value = '';
      });
      grid.appendChild(field('预设', presetSel));
    }

    const idInput = textInput('ag-cmd-agent-id', editing?.id || '', '例如 my-agent', Boolean(editing));
    grid.appendChild(field('ID（唯一标识）', idInput));
    grid.appendChild(field('显示名称', textInput('ag-cmd-agent-name', editing?.name || '', '例如 My Coding Agent')));

    const protocolSel = mkSelect(
      'ag-cmd-agent-protocol',
      [
        { value: 'acp', label: 'ACP (JSON-RPC stdio)' },
        { value: 'cli', label: '通用 CLI 子进程' }
      ],
      editing?.protocol || 'acp'
    );
    grid.appendChild(field('协议类型', protocolSel));
    grid.appendChild(field('可执行命令', textInput('ag-cmd-agent-command', editing?.command || '', '例如 dsh 或 claude-code-acp')));
    form.appendChild(grid);

    form.appendChild(field('固定启动参数（空格分隔）', textInput('ag-cmd-agent-args', (editing?.args || []).join(' '), '例如 --profile acp')));
    form.appendChild(
      field(
        '备选命令别名（逗号或空格分隔，可选）',
        textInput('ag-cmd-agent-fallback', (editing?.fallbackCommands || []).join(', '), '例如 agent 或 qoderclicn')
      )
    );

    const cliBox = el('div', 'ag-cmd-grid');
    cliBox.setAttribute('data-ag-cmd-cli-extra', '1');
    cliBox.style.display = (editing?.protocol || 'acp') === 'cli' ? '' : 'none';
    cliBox.appendChild(
      field(
        'CLI Prompt 传入方式',
        mkSelect(
          'ag-cmd-agent-prompt-via',
          [
            { value: 'arg', label: '命令行参数 ({{prompt}})' },
            { value: 'stdin', label: '标准输入 stdin' }
          ],
          cli.promptVia || 'arg'
        )
      )
    );
    cliBox.appendChild(
      field(
        'CLI 输出格式',
        mkSelect(
          'ag-cmd-agent-output-format',
          [
            { value: 'text', label: '纯文本 stdout' },
            { value: 'ndjson', label: 'NDJSON 事件流' }
          ],
          cli.outputFormat || 'text'
        )
      )
    );
    cliBox.appendChild(
      field(
        'NDJSON 方言（输出为 NDJSON 时生效）',
        mkSelect(
          'ag-cmd-agent-ndjson-dialect',
          [
            { value: 'dsh', label: 'DSH 默认事件流' },
            { value: 'claude', label: 'Claude stream-json' },
            { value: 'codex', label: 'Codex exec --json' },
            { value: 'gemini', label: 'Gemini stream-json' },
            { value: 'generic', label: '通用兼容 (generic)' }
          ],
          cli.ndjsonDialect || 'dsh'
        )
      )
    );
    cliBox.appendChild(
      field(
        'CLI 参数模板（支持 {{prompt}} {{cwd}} {{model}} {{reasoningEffort}} {{sessionId}} {{permissionArgs}}）',
        textInput('ag-cmd-agent-args-template', (cli.argsTemplate || []).join(' '), '例如 -p {{prompt}}')
      )
    );
    cliBox.appendChild(
      field(
        '会话恢复参数模板（可选，留空表示不启用恢复）',
        textInput(
          'ag-cmd-agent-resume-template',
          (cli.resumeArgsTemplate || []).join(' '),
          '例如 -p --resume {{sessionId}} --output-format stream-json'
        )
      )
    );
    form.appendChild(cliBox);

    protocolSel.addEventListener('change', () => {
      cliBox.style.display = protocolSel.value === 'cli' ? '' : 'none';
    });

    const footer = el('div', 'ag-cmd-control-group');
    const submit = btn('ag-cmd-btn is-primary', '保存并探测', 'save-agent');
    submit.type = 'submit';
    footer.appendChild(submit);
    form.appendChild(footer);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void handleAction('save-agent', {}, form);
    });
    card.appendChild(form);
    return card;
  }

  function readAgentForm(form, currentState) {
    const value = (sel) => form.querySelector?.(sel)?.value ?? '';
    const id = value('.ag-cmd-agent-id').trim();
    const name = value('.ag-cmd-agent-name').trim();
    const protocol = value('.ag-cmd-agent-protocol') || 'acp';
    const command = value('.ag-cmd-agent-command').trim();
    if (!id || !name || !command) {
      showToast('ID、显示名称与可执行命令均为必填项');
      return null;
    }
    const argsStr = value('.ag-cmd-agent-args').trim();
    const args = argsStr ? argsStr.split(/\s+/) : [];
    const fallbackRaw = value('.ag-cmd-agent-fallback').trim();
    const fallbackCommands = fallbackRaw ? fallbackRaw.split(/[\s,]+/).filter(Boolean) : [];
    const existing = (currentState?.settings.agents || []).find((a) => a.id === id);

    const payload = {
      id,
      name,
      protocol,
      command,
      ...(fallbackCommands.length ? { fallbackCommands } : {}),
      args,
      enabled: existing?.enabled ?? true,
      ...(existing?.description ? { description: existing.description } : {}),
      ...(existing?.env ? { env: existing.env } : {})
    };

    if (protocol === 'cli') {
      const promptVia = value('.ag-cmd-agent-prompt-via') || 'arg';
      const outputFormat = value('.ag-cmd-agent-output-format') || 'text';
      const ndjsonDialect = value('.ag-cmd-agent-ndjson-dialect').trim();
      const tplRaw = value('.ag-cmd-agent-args-template').trim();
      const resumeRaw = value('.ag-cmd-agent-resume-template').trim();
      const resumeArgsTemplate = resumeRaw ? resumeRaw.split(/\s+/).filter(Boolean) : undefined;
      payload.cliOptions = {
        promptVia,
        outputFormat,
        ...(outputFormat === 'ndjson' && ndjsonDialect ? { ndjsonDialect } : {}),
        argsTemplate: tplRaw ? tplRaw.split(/\s+/) : [],
        ...(resumeArgsTemplate?.length ? { resumeArgsTemplate } : {}),
        ...(existing?.cliOptions?.sessionIdField ? { sessionIdField: existing.cliOptions.sessionIdField } : {}),
        ...(existing?.cliOptions?.permissionArgs ? { permissionArgs: existing.cliOptions.permissionArgs } : {})
      };
    }
    return payload;
  }

  // ------------------------------------------------------------- diff modal

  async function openDiff(taskId, initial = {}) {
    await withBusy(async () => {
      const maxChars = initial.maxChars || 16000;
      const res = await cmdRpc('task.diff', { taskId, maxChars });
      diffState = { taskId, file: '', maxChars, data: res };
      renderDiffModal();
    });
  }

  async function reloadDiff() {
    if (!diffState) return;
    await withBusy(async () => {
      const res = await cmdRpc('task.diff', {
        taskId: diffState.taskId,
        file: diffState.file || undefined,
        maxChars: diffState.maxChars
      });
      diffState.data = res;
      renderDiffModal();
    });
  }

  function closeModal() {
    diffState = null;
    modalEl?.remove?.();
    modalEl = null;
  }

  function renderDiffModal() {
    if (!diffState) {
      modalEl?.remove?.();
      modalEl = null;
      return;
    }
    if (!modalEl?.isConnected) {
      modalEl = el('div', 'ag-cmd-modal-backdrop');
      modalEl.id = MODAL_ID;
      modalEl.setAttribute('data-ag-plugin-ui', '1');
      modalEl.setAttribute('data-ag-no-i18n', '1');
      modalEl.addEventListener('click', (event) => {
        if (event.target === modalEl) closeModal();
      });
      document.body?.appendChild(modalEl);
    }
    modalEl.innerHTML = '';
    const modal = el('div', 'ag-cmd-modal');
    const head = el('div', 'ag-cmd-card-row');
    const headLeft = el('div');
    headLeft.appendChild(el('strong', '', `变更 Diff 审查 · ${escapeHtml(diffState.taskId)}`));
    const worktree = diffState.data?.worktree;
    if (worktree?.worktreePath) {
      headLeft.appendChild(el('div', 'ag-cmd-muted ag-cmd-mono', escapeHtml(worktree.worktreePath)));
    }
    head.appendChild(headLeft);
    head.appendChild(btn('ag-cmd-btn is-sm', '关闭', 'close-diff'));
    modal.appendChild(head);

    const diff = diffState.data?.diff;
    const controls = el('div', 'ag-cmd-control-group');
    const fileSel = el('select', 'ag-cmd-diff-file');
    fileSel.setAttribute('aria-label', '选择文件');
    fileSel.appendChild(mkOption('', '全部文件', !diffState.file));
    for (const file of diff?.changedFiles || []) {
      fileSel.appendChild(
        mkOption(file.path, `${(String(file.status)[0] || 'M').toUpperCase()} ${file.path}`, diffState.file === file.path)
      );
    }
    fileSel.addEventListener('change', () => {
      diffState.file = fileSel.value;
      void reloadDiff();
    });
    const maxSel = mkSelect(
      'ag-cmd-diff-max',
      [
        { value: '4000', label: '4K 字符' },
        { value: '16000', label: '16K 字符' },
        { value: '60000', label: '60K 字符' }
      ],
      String(diffState.maxChars)
    );
    maxSel.setAttribute('aria-label', 'Diff 展示字符上限');
    maxSel.addEventListener('change', () => {
      diffState.maxChars = Number(maxSel.value) || 16000;
      void reloadDiff();
    });
    controls.appendChild(fileSel);
    controls.appendChild(maxSel);
    modal.appendChild(controls);

    modal.appendChild(el('div', 'ag-cmd-muted ag-cmd-mono', escapeHtml(diff?.statText || '')));
    const body = el('div', 'ag-cmd-modal-body');
    body.appendChild(el('pre', 'ag-cmd-pre', escapeHtml(diff?.diffPreview || '(无文本差异)')));
    modal.appendChild(body);
    if (diff?.truncated) {
      modal.appendChild(el('div', 'ag-cmd-muted', 'Diff 过长，已按上限截断展示；可用上方选项调整。'));
    }
    modalEl.appendChild(modal);
  }

  // ------------------------------------------------------------- polling

  function schedulePoll() {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    if (disposed) return;
    const active = (state?.tasks || []).some((t) => ACTIVE_STATUSES.includes(t.status));
    pollTimer = setTimeout(pollTick, isPanelOpen() || active ? POLL_ACTIVE_MS : POLL_IDLE_MS);
  }

  async function pollTick() {
    pollTimer = null;
    if (disposed) return;
    try {
      if (isPanelOpen()) {
        if (!refreshInflight && !formInterference()) await refreshState(false);
      } else {
        const res = await cmdRpc('task.status', {});
        if (!disposed) updateBadge(res);
      }
    } catch (err) {
      if (isPanelOpen() && !state) {
        loadError = String(err?.message || err);
        renderPanel();
      }
    }
    schedulePoll();
  }

  // ------------------------------------------------------------- lifecycle

  function start() {
    enhanceTimer = setInterval(ensureLauncher, ENHANCE_MS);
    ensureLauncher();
    schedulePoll();
  }

  function teardown() {
    disposed = true;
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    if (enhanceTimer) {
      clearInterval(enhanceTimer);
      enhanceTimer = null;
    }
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    launcherEl?.remove?.();
    launcherEl = null;
    panelEl?.remove?.();
    panelEl = null;
    modalEl?.remove?.();
    modalEl = null;
    document.getElementById?.(TOAST_ID)?.remove?.();
  }

  window.__agForestCommanderTeardown = teardown;
  if (typeof ctx?.onCleanup === 'function') ctx.onCleanup(teardown);

  if (ctx && ctx.__agCommanderExposeForTest) {
    ctx.__agCommanderExports = {
      handleAction,
      refreshState,
      applyPayload: (data) => {
        state = data;
        loadError = '';
        renderPanel();
        updateBadge(data);
      },
      loadPresets,
      pollTick,
      ensureLauncher,
      openPanel,
      closePanel,
      updateBadge,
      showToast,
      toastLog,
      escapeHtml,
      statusBadgeClass,
      statusLabel,
      formatDuration,
      toFileUri,
      readAgentForm,
      teardown,
      get state() {
        return state;
      },
      set state(value) {
        state = value;
      },
      get loadError() {
        return loadError;
      },
      set loadError(value) {
        loadError = value;
        renderPanel();
      },
      get panel() {
        return panelEl;
      },
      get launcher() {
        return launcherEl;
      },
      get modal() {
        return modalEl;
      },
      get activeTab() {
        return activeTab;
      },
      set activeTab(value) {
        activeTab = value;
      },
      get busyAction() {
        return busyAction;
      }
    };
  }

  if (document.body) {
    start();
  } else {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  }
})(typeof ctx !== 'undefined' ? ctx : undefined);
