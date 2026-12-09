/**
 * 幽林深色 · 会话分支、原位编辑与侧栏用户卡片
 *
 * Conversation fork, in-place edit and the sidebar user card (account trigger)
 * adapted from WhiteBr1ck/agy-powertools (MIT License). This module owns only the
 * DOM adapters and edit lifecycle; host service discovery and minified-symbol
 * resolution live in native-bridge.js.
 */
(function (ctx) {
  'use strict';

  try {
    if (typeof window.__agForestPowerToolsTeardown === 'function') {
      window.__agForestPowerToolsTeardown();
    }
  } catch (e) {}

  const PREFS_STORAGE_KEY = 'ag-forest-powertools-prefs';
  const DEFAULT_PREFS = { branch: true, edit: true, gitBar: true };
  const ENHANCE_DELAY_MS = 80;
  const ROUTE_CHECK_MS = 600;
  const TERMINAL_FONT_FAMILY =
    "'Maple Mono NF CN', 'Maple Mono NF', 'Maple Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
  const TERMINAL_FONT_SIZE = 13;
  const FORK_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="7" cy="5" r="2.2" stroke="currentColor" stroke-width="1.8"/><circle cx="17" cy="5" r="2.2" stroke="currentColor" stroke-width="1.8"/><circle cx="17" cy="19" r="2.2" stroke="currentColor" stroke-width="1.8"/><path d="M7 7.2v3.3a4.5 4.5 0 0 0 4.5 4.5h3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M17 7.2v9.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
  const EDIT_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true"><path d="M200-200h50.46L660-609.46l-50.46-50.46L200-250.46V-200Zm-60 60v-135.38L667.62-802.77q9.07-8.24 20.04-12.74T710.65-820t23.31 4.27 19.97 13.58l48.85 49.46q9.31 8.69 13.27 20T820-710.07q0 12.07-4.12 23.03T802.77-667L275.38-140H140Zm584.38-510.15-50.23-50.23 50.23 50.23Zm-126.13 75.9-24.79-25.67 50.46 50.46-25.67-24.79Z"/></svg>';
  const SCROLL_TO_USER_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="h-4 w-4"><circle cx="9" cy="7.5" r="3.3"/><path d="M3.2 20.2c0-3.2 2.6-5.4 5.8-5.4 1.5 0 2.8.5 3.8 1.3"/><path d="M18.6 20V9.6"/><path d="m15.6 12.6 3-3 3 3"/></svg>';
  // 宿主 tooltip 通过 React 注册表按 data-tooltip-id 解析文案，原生按钮同样走这条链路。
  const SCROLL_TOOLTIP_ID = 'ag-pt-scroll-user-tooltip';

  const bridge = window.__agForestNativeBridge;
  if (!bridge) return;

  let prefs = readPrefs();
  let disposed = false;
  let enhanceTimer = null;
  let routeTimer = null;
  let toastTimer = null;
  let lastRoute = location.pathname;
  let pendingEdit = null;
  const suspendedEdits = new Map();
  const composerRecoveries = new Map();
  const editSubmissions = new Set();
  let openEditRequest = null;
  const branching = new Set();
  const externalSettings = new Map();
  let observer = null;
  let tooltipRegistrar = null;
  let tooltipRegistration = null;
  let tooltipLabel = '';

  function isZhLang() {
    try {
      const attr = String(document.documentElement?.getAttribute?.('data-ag-lang') || '').trim().toLowerCase();
      if (attr === 'en' || attr.startsWith('en-')) return false;
      if (attr.startsWith('zh')) return true;
    } catch (e) {}
    // Antigravity keeps <html lang="en"> for some localized builds; visible
    // section headers are the reliable signal for what the user actually sees.
    for (const header of document.querySelectorAll?.('[data-testid="section-header"]') || []) {
      const text = String(header?.innerText || header?.textContent || '').trim();
      if (!text) continue;
      if (/[\u4e00-\u9fff]/.test(text)) return true;
      if (/^(projects|pinned conversations)$/i.test(text)) return false;
    }
    if (/^zh/i.test(navigator.language || '')) return true;
    const lang = document.documentElement?.lang || '';
    return lang ? /^zh/i.test(lang) : true;
  }

  function copy() {
    const zh = isZhLang();
    return zh
      ? {
          forkResponse: '分支到新聊天',
          forkSession: '分支会话',
          scrollToUser: '滚动到用户消息',
          editMessage: '编辑消息',
          editTitle: '正在编辑此条消息（发送后将从此处重新生成）',
          editHint: 'Enter 发送，Shift+Enter 换行',
          cancel: '取消',
          send: '发送',
          empty: '请输入消息',
          unsupported: '当前消息不支持编辑',
          editBusy: '请等待当前轮次结束后再编辑消息',
          editUnavailable: '暂时无法编辑此消息',
          editRevertFailed: '无法回退到此消息，你的修改已保留',
          branchFailed: '无法创建会话分支',
          sendFailed: '重新发送失败，草稿已保留',
          sent: '已重新发送',
          branchSetting: '会话分支',
          branchSettingDesc: '在回答底部和会话菜单中提供分支入口',
          editSetting: '消息原位编辑',
          editSettingDesc: '直接在被编辑的用户消息下方修改并重新发送',
          userCardAria: '账号与设置',
          accountsTitle: '账号',
          accountsOpenSettings: '打开系统设置',
          accountsAdd: '登录新账号',
          accountsAddingHint: '请在 Antigravity 中退出当前账号并登录新账号，登录完成后会自动收录',
          accountsCancelAdd: '取消添加',
          accountsSwitching: '切换中…',
          accountsSwitchFailed: '切换账号失败',
          accountsDisabled: '已停用',
          accountsDisable: '停用',
          accountsEnable: '启用',
          accountsRename: '重命名',
          accountsRemove: '移除',
          accountsRemoveConfirm: '移除该账号的凭据备份？',
          accountsLoadFailed: '未能读取账号列表',
          accountsNoAccounts: '尚未收录任何账号',
          accountsRelaunchHint: 'Antigravity 将自动重启',
          accountsManualRestart: '请手动重启 Antigravity 以完成切换',
          accountsVaultUnavailable: '账号功能不可用（凭据库初始化失败）',
          accountsAliasPrompt: '输入账号别名（留空清除）',
          accountsNoCredential: '无凭据',
          gitSetting: '输入框 Git 分支栏',
          gitSettingDesc: '在输入框上方显示工作区与当前分支，可切换分支',
          gitLocal: '本机',
          gitWorktree: '工作树',
          gitDeleted: '已删除',
          gitClickOpen: '点击打开目录',
          gitFolders: '项目目录',
          gitPopoverAria: '工作树与分支',
          gitSearchBranches: '搜索分支',
          gitLoading: '正在读取分支…',
          gitNoMatch: '没有匹配的分支',
          gitLoadFailed: '未能读取分支列表',
          gitSwitching: '切换中…',
          gitSwitchFailed: '切换分支失败',
          gitConflict: '本地有未提交的更改，已安全中止切换',
          gitOpInProgress: '当前处于 Git 操作中，暂不支持切换分支',
          gitCheckedOut: '已检出于',
          selectLoading: '检测中…',
          selectUnavailable: '—'
        }
      : {
          forkResponse: 'Branch to new chat',
          forkSession: 'Fork conversation',
          scrollToUser: 'Scroll to user message',
          editMessage: 'Edit message',
          editTitle: 'Editing this message (sending regenerates from here)',
          editHint: 'Enter to send, Shift+Enter for a new line',
          cancel: 'Cancel',
          send: 'Send',
          empty: 'Enter a message',
          unsupported: 'This message cannot be edited',
          editBusy: 'Wait for the current turn to finish before editing this message',
          editUnavailable: 'This message cannot be edited right now',
          editRevertFailed: 'Could not revert to this message. Your edit was kept',
          branchFailed: 'Unable to branch conversation',
          sendFailed: 'Resend failed. Your draft was kept',
          sent: 'Message resent',
          branchSetting: 'Conversation branching',
          branchSettingDesc: 'Add branch actions to responses and conversation menus',
          editSetting: 'In-place message editing',
          editSettingDesc: 'Edit a user message directly below it and resend',
          userCardAria: 'Account & settings',
          accountsTitle: 'Accounts',
          accountsOpenSettings: 'Open settings',
          accountsAdd: 'Add account',
          accountsAddingHint: 'Sign out and sign in with the new account in Antigravity. It will be captured automatically after sign-in',
          accountsCancelAdd: 'Cancel',
          accountsSwitching: 'Switching…',
          accountsSwitchFailed: 'Failed to switch account',
          accountsDisabled: 'Disabled',
          accountsDisable: 'Disable',
          accountsEnable: 'Enable',
          accountsRename: 'Rename',
          accountsRemove: 'Remove',
          accountsRemoveConfirm: "Remove this account's saved credential?",
          accountsLoadFailed: 'Failed to load accounts',
          accountsNoAccounts: 'No accounts captured yet',
          accountsRelaunchHint: 'Antigravity will restart automatically',
          accountsManualRestart: 'Please restart Antigravity manually to finish switching',
          accountsVaultUnavailable: 'Accounts unavailable (credential vault failed to start)',
          accountsAliasPrompt: 'Enter an alias (empty to clear)',
          accountsNoCredential: 'No credential',
          gitSetting: 'Composer Git branch bar',
          gitSettingDesc: 'Show workspace and current branch above the composer with branch switching',
          gitLocal: 'Local',
          gitWorktree: 'Worktree',
          gitDeleted: 'Deleted',
          gitClickOpen: 'Click to open folder',
          gitFolders: 'Project folders',
          gitPopoverAria: 'Worktree & branch',
          gitSearchBranches: 'Search branches',
          gitLoading: 'Loading branches…',
          gitNoMatch: 'No matching branches',
          gitLoadFailed: 'Failed to load branches',
          gitSwitching: 'Switching…',
          gitSwitchFailed: 'Failed to switch branch',
          gitConflict: 'Uncommitted local changes conflict with that branch',
          gitOpInProgress: 'Cannot switch branches while a Git operation is in progress',
          gitCheckedOut: 'Checked out in',
          selectLoading: 'Detecting…',
          selectUnavailable: '—'
        };
  }

  function normalizePrefs(value) {
    const source = value && typeof value === 'object' ? value : {};
    return {
      branch: source.branch === undefined ? DEFAULT_PREFS.branch : Boolean(source.branch),
      edit: source.edit === undefined ? DEFAULT_PREFS.edit : Boolean(source.edit),
      gitBar: source.gitBar === undefined ? DEFAULT_PREFS.gitBar : Boolean(source.gitBar)
    };
  }

  function readPrefs() {
    try {
      const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
      return normalizePrefs(raw ? JSON.parse(raw) : null);
    } catch (e) {
      return { ...DEFAULT_PREFS };
    }
  }

  function savePrefs() {
    try {
      window.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
    } catch (e) {}
  }

  function showToast(message, tone = 'error') {
    if (!document.body) return;
    let node = document.getElementById('ag-pt-toast');
    if (!node) {
      node = document.createElement('div');
      node.id = 'ag-pt-toast';
      node.setAttribute('role', 'status');
      node.setAttribute('data-ag-plugin-ui', '1');
      node.setAttribute('data-ag-no-i18n', '1');
      document.body.appendChild(node);
    }
    node.dataset.tone = tone;
    node.textContent = message;
    node.removeAttribute('hidden');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastTimer = null;
      node?.remove?.();
    }, tone === 'error' ? 5200 : 2400);
  }

  window.__agForestPowerToolsNotify = showToast;

  function currentConversationId() {
    return bridge.currentConversationId() || String(location.pathname).match(/^\/c\/([^/]+)/)?.[1] || '';
  }

  function makeButton(className, label, iconHtml) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.setAttribute('aria-label', label);
    button.setAttribute('title', label);
    button.innerHTML = `${iconHtml}<span>${label}</span>`;
    return button;
  }

  // ---------------------------------------------------------------- branching

  function maxResponseStepIndex(response) {
    let max = -1;
    for (const node of response?.querySelectorAll?.('[data-step-index]') || []) {
      const value = Number(node.getAttribute('data-step-index'));
      if (Number.isInteger(value) && value > max) max = value;
    }
    return max;
  }

  async function runBranch(conversationId, stepIndex = -1, sourceElement = null, sourceTitle = '') {
    if (!conversationId || branching.has(conversationId)) return null;
    const t = copy();
    branching.add(conversationId);
    try {
      const service = bridge.getService(sourceElement || document.body);
      const result = await bridge.fork(conversationId, stepIndex, {
        autoRename: false,
        service,
        sourceTitle
      });
      if (result.warnings?.length) {
        showToast(result.warnings.join('\n'), 'warning');
      }
      void bridge.renameForkedConversation(conversationId, result.conversationId, sourceTitle);
      await bridge.navigateToConversation(result.conversationId, result.projectId);
      return result.conversationId;
    } catch (error) {
      showToast(`${t.branchFailed}：${error.message || error}`, 'error');
      return null;
    } finally {
      branching.delete(conversationId);
    }
  }

  function ensureResponseBranchActions() {
    for (const response of document.querySelectorAll('[data-testid="agent-response"]')) {
      const existing = response.querySelector('[data-ag-pt-response-actions]');
      if (existing) {
        const button = existing.querySelector('[data-ag-pt-fork-response]');
        const label = copy().forkResponse;
        if (button && button.textContent.trim() !== label) {
          button.innerHTML = `${FORK_SVG}<span>${label}</span>`;
          button.setAttribute('aria-label', label);
          button.setAttribute('title', label);
        }
        continue;
      }
      if (!response.querySelector('[data-testid="worked-for-collapsible"]')) continue;
      const stepIndex = maxResponseStepIndex(response);
      if (stepIndex < 0) continue;
      const row = document.createElement('div');
      row.className = 'ag-pt-response-actions';
      row.setAttribute('data-ag-pt-response-actions', '1');
      row.setAttribute('data-ag-plugin-ui', '1');
      row.setAttribute('data-ag-no-i18n', '1');
      const button = makeButton('ag-pt-response-action', copy().forkResponse, FORK_SVG);
      button.setAttribute('data-ag-pt-fork-response', '1');
      button.setAttribute('data-ag-no-i18n', '1');
      button.addEventListener('click', async (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (button.disabled) return;
        button.disabled = true;
        const id = currentConversationId();
        const ok = await runBranch(id, stepIndex, response);
        if (!ok && button.isConnected) {
          button.disabled = false;
          button.classList.remove('is-busy');
        }
      });
      row.appendChild(button);
      response.appendChild(row);
    }
  }

  // ------------------------------------------------------- scroll to user message

  // 回答工具栏只属于它前方最近的一条用户消息；按文档顺序取最后一条位于其前面的
  // user-message，避免依赖宿主内部的轮次 ID 或虚拟列表索引。
  function precedingUserMessage(element) {
    // 优先限定在当前轮次容器内，分屏时不会取到另一侧会话的用户消息。
    const scope =
      element.closest?.('.scroll-mt-4') ||
      element.closest?.('[data-testid="conversation-view"]') ||
      document;
    let target = null;
    for (const user of scope.querySelectorAll('[data-testid="user-message"]')) {
      // 4 即 Node.DOCUMENT_POSITION_FOLLOWING，表示 user 排在 element 之前。
      if (user.compareDocumentPosition(element) & 4) target = user;
    }
    return target;
  }

  function scrollToUserMessage(element) {
    const user = precedingUserMessage(element);
    if (!user) return false;
    const target = user.closest?.('.scroll-mt-4') || user;
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    target.scrollIntoView?.({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    return true;
  }

  // 从原生按钮的 React Fiber 向上找到 tooltip 注册表，注册后 data-tooltip-id
  // 才能被宿主的全局 Tooltip 层解析；注册表只在根节点，名称随构建变化。
  function findTooltipRegistrar(anchor) {
    const fiberKey = Object.keys(anchor || {}).find((key) => key.startsWith('__reactFiber$'));
    let fiber = fiberKey ? anchor[fiberKey] : null;
    for (let depth = 0; fiber && depth < 400; depth++, fiber = fiber.return) {
      const value = fiber.memoizedProps?.value;
      const register = value && typeof value === 'object' ? value.register : null;
      if (typeof register === 'function' && register.length === 2 && String(register).includes('.current[')) {
        return register;
      }
    }
    return null;
  }

  function registerScrollTooltip(anchor, label) {
    const register = findTooltipRegistrar(anchor);
    if (!register) return false;
    if (register === tooltipRegistrar && label === tooltipLabel && tooltipRegistration) return true;
    try {
      tooltipRegistration?.();
    } catch (e) {}
    tooltipRegistration = null;
    tooltipRegistrar = register;
    tooltipLabel = label;
    try {
      tooltipRegistration = register(SCROLL_TOOLTIP_ID, {
        body: label,
        place: 'top-start',
        delayShow: 300,
        delayHide: 300
      });
      return true;
    } catch (e) {
      tooltipRegistrar = null;
      tooltipLabel = '';
      return false;
    }
  }

  function syncScrollTooltip(button, anchor, label) {
    const registered = registerScrollTooltip(anchor, label);
    if (registered) {
      button.removeAttribute('title');
      if (button.getAttribute('data-tooltip-id') !== SCROLL_TOOLTIP_ID) {
        button.setAttribute('data-tooltip-id', SCROLL_TOOLTIP_ID);
      }
    } else {
      button.removeAttribute('data-tooltip-id');
      if (button.getAttribute('title') !== label) button.setAttribute('title', label);
    }
    return registered;
  }

  function ensureScrollToUserButtons() {
    for (const toolbar of document.querySelectorAll('[data-testid="cascade-system-message-toolbar"]')) {
      // 只处理带回答反馈按钮的原生工具栏，系统消息行不插入。
      if (!toolbar.querySelector('button[aria-pressed]')) continue;
      const copyButton = toolbar.querySelector(
        'button[data-tooltip-id^="copy-"], button[data-ag-orig-aria-label="Copy"]'
      );
      const group = copyButton?.parentElement;
      if (!group) continue;
      const label = copy().scrollToUser;
      const existing = toolbar.querySelector('[data-ag-pt-scroll-user]');
      if (existing) {
        if (existing.getAttribute('aria-label') !== label) {
          existing.setAttribute('aria-label', label);
        }
        syncScrollTooltip(existing, copyButton, label);
        continue;
      }
      const button = document.createElement('button');
      button.type = 'button';
      // 复用宿主复制按钮的类名，跟随原生图标按钮的尺寸、配色与悬浮反馈。
      button.className = copyButton.className;
      button.setAttribute('data-ag-pt-scroll-user', '1');
      button.setAttribute('data-ag-plugin-ui', '1');
      button.setAttribute('data-ag-no-i18n', '1');
      button.setAttribute('aria-label', label);
      syncScrollTooltip(button, copyButton, label);
      button.innerHTML = SCROLL_TO_USER_SVG;
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        scrollToUserMessage(toolbar);
      });
      copyButton.parentNode?.insertBefore(button, copyButton.nextSibling);
    }
  }

  function nativeMenuConversationId(menu) {
    const trigger =
      (menu.getAttribute('aria-labelledby') && document.getElementById(menu.getAttribute('aria-labelledby'))) ||
      document.querySelector('[data-testid="conversation-kebab"][aria-expanded="true"]');
    const row = trigger?.closest?.('[data-testid="conversation-row-sidebar"]');
    const link =
      row?.querySelector?.('a[href^="/c/"]') ||
      trigger?.closest?.('a[href^="/c/"]') ||
      row?.closest?.('a[href^="/c/"]');
    const id = String(link?.getAttribute?.('href') || '').match(/^\/c\/([^/?#]+)/)?.[1] || '';
    return { id, trigger, link };
  }

  function injectNativeMenu(menu) {
    const model = nativeMenuConversationId(menu);
    if (!model.id) return;
    const template = menu.querySelector('[data-testid="conversation-split-submenu"]');
    if (!template) return;
    const item = document.createElement('div');
    item.setAttribute('role', 'menuitem');
    item.setAttribute('tabindex', '-1');
    item.setAttribute('data-ag-pt-fork-menu', '1');
    item.setAttribute('data-testid', 'ag-pt-fork-session-menu-item');
    item.setAttribute('data-ag-plugin-ui', '1');
    item.setAttribute('data-ag-no-i18n', '1');
    item.className = template.className;
    // 原生菜单复用了「分屏」项的 justify-between，只有左侧成组才与其它菜单项同列对齐
    item.innerHTML = `<span class="flex items-center gap-1.5 min-w-0 flex-1 truncate">${FORK_SVG}<span>${copy().forkSession}</span></span>`;
    item.addEventListener(
      'click',
      async (event) => {
        event.preventDefault();
        event.stopImmediatePropagation?.();
        event.stopPropagation();
        try {
          model.trigger?.click?.();
        } catch (e) {}
        const title = copy().forkSession;
        await runBranch(model.id, -1, menu, title);
      },
      true
    );
    template.parentNode?.insertBefore(item, template);
  }

  function injectCustomMenu(menu) {
    const id = menu.getAttribute('data-cascade-id') || '';
    if (!id || menu.querySelector('[data-ag-pt-fork-menu]')) return;
    const split = menu.querySelector('[data-menu-act="split"]');
    const archive = menu.querySelector('[data-menu-act="archive"]');
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'ag-sb-menu-item ag-pt-menu-item';
    item.setAttribute('role', 'menuitem');
    item.setAttribute('data-ag-pt-fork-menu', '1');
    item.setAttribute('data-ag-plugin-ui', '1');
    item.setAttribute('data-ag-no-i18n', '1');
    item.innerHTML = `<span class="ag-sb-menu-item-left"><span class="ag-sb-menu-item-icon">${FORK_SVG}</span><span>${copy().forkSession}</span></span>`;
    item.addEventListener('click', async (event) => {
      event.preventDefault();
      event.stopPropagation();
      menu.remove();
      await runBranch(id, -1, menu);
    });
    (split || archive || menu.lastElementChild)?.parentNode?.insertBefore(item, split || archive || menu.lastElementChild);
  }

  function ensureMenus() {
    const nativeMenus = document.querySelectorAll('[role="menu"]');
    for (const menu of nativeMenus) {
      if (!menu.querySelector('[data-testid="conversation-rename-menu-item"]')) continue;
      if (menu.querySelector('[data-ag-pt-fork-menu]')) continue;
      injectNativeMenu(menu);
    }
    const customMenu = document.getElementById('ag-sb-kebab-menu');
    if (customMenu) injectCustomMenu(customMenu);
  }

  function cleanupBranchUi() {
    for (const node of document.querySelectorAll(
      '[data-ag-pt-response-actions], [data-ag-pt-fork-menu]'
    )) {
      node.remove();
    }
  }

  // ------------------------------------------------------------ in-place edit

  function requiresModEnter(element, inputBox) {
    for (const source of [element, inputBox]) {
      const fiberKey = Object.keys(source || {}).find((key) => key.startsWith('__reactFiber$'));
      for (let node = fiberKey ? source[fiberKey] : null; node; node = node.return) {
        const props = node.memoizedProps;
        if (!props || typeof props !== 'object') continue;
        if (typeof props.sendWithModEnter === 'boolean') return props.sendWithModEnter;
        if (typeof props.sendWithEnter === 'boolean') return !props.sendWithEnter;
      }
    }
    return false;
  }

  // 宿主的自动补全会常驻 2×2 的隐藏 listbox。只看 DOM 是否存在会让
  // Escape / Enter 永远被当成"弹层打开中"，因此必须同时校验可见性与尺寸。
  function isVisiblePopup(node) {
    if (!node || node.isConnected === false) return false;
    if (typeof node.checkVisibility === 'function') {
      try {
        if (!node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
      } catch (e) {}
    }
    const rect = node.getBoundingClientRect?.();
    return Boolean(rect && rect.width >= 8 && rect.height >= 8);
  }

  function hasOpenPopup() {
    const nodes = document.querySelectorAll(
      '[role="listbox"], [role="menu"], [data-select-popup], [data-testid="agy-context-popup"]'
    );
    for (const node of nodes) {
      if (isVisiblePopup(node)) return true;
    }
    return false;
  }

  // 宿主在流式结束时可能替换同会话的输入框；旧 inputBox 一旦脱离 React 树
  // 就不能再插回原位，只能找到新挂载的输入框并把草稿恢复到它上面。
  function findMountedEditComposer(cascadeId) {
    const inputs = document.querySelectorAll?.('[data-testid="agent-input-box"]') || [];
    for (const inputBox of inputs) {
      if (!inputBox?.isConnected || inputBox.closest?.('[data-ag-pt-inline-edit-host]')) continue;
      const target = bridge.getComposer(inputBox);
      const identity =
        bridge.getComposerCascadeId(inputBox) ||
        bridge.getComposerCascadeId(target?.box?.getInputCardElement?.()) ||
        '';
      if (identity === cascadeId && target?.box && target?.editor) {
        return { inputBox, box: target.box, editor: target.editor };
      }
    }
    return null;
  }

  function restoreComposerHome(edit, restoreDraft = true) {
    if (!edit) return false;
    try {
      const homeId = bridge.getComposerCascadeId(edit.homeParent);
      const homeMatches = homeId ? homeId === edit.cascadeId : currentConversationId() === (edit.homeRoute || '');
      const connectedHome = Boolean(edit.homeParent?.isConnected) && homeMatches;
      let target =
        connectedHome && edit.inputBox?.parentNode === edit.homeParent
          ? { inputBox: edit.inputBox, box: edit.box, editor: edit.editor }
          : findMountedEditComposer(edit.cascadeId);
      if (!target && edit.inputBox && connectedHome) {
        if (edit.inputBox.parentNode === edit.host) {
          const reference = edit.homeNext?.parentNode === edit.homeParent ? edit.homeNext : null;
          edit.homeParent.insertBefore(edit.inputBox, reference);
        }
        if (edit.inputBox.parentNode === edit.homeParent) {
          target = { inputBox: edit.inputBox, box: edit.box, editor: edit.editor };
        }
      }
      if (!target) return false;
      if (restoreDraft) {
        if (!bridge.applyEditorSnapshot(target.editor, edit.savedSnapshot)) return false;
        try {
          target.box?.setMediaAttachments?.(edit.savedMedia || []);
        } catch (e) {}
      }
      if (edit.inputBox !== target.inputBox && edit.inputBox?.parentNode === edit.host) {
        edit.inputBox.remove?.();
      }
      if (edit.inputBox?.parentNode === edit.host) return false;
      edit.host?.remove?.();
      edit.element?.removeAttribute?.('data-ag-pt-editing-target');
      return true;
    } catch (e) {
      return false;
    }
  }

  function preserveEdit(edit, editSnapshot, editMedia) {
    const record = {
      cascadeId: edit.cascadeId,
      stepIndex: edit.stepIndex,
      originalItems: edit.originalItems,
      editSnapshot,
      editMedia,
      savedSnapshot: edit.savedSnapshot,
      savedMedia: edit.savedMedia,
      comments: edit.comments,
      route: edit.route
    };
    suspendedEdits.set(edit.cascadeId, record);
    return record;
  }

  function endInlineEdit(edit, restoreDraft = true) {
    pendingEdit = null;
    edit.restoreDraft = restoreDraft;
    if (!restoreComposerHome(edit, restoreDraft)) {
      composerRecoveries.set(edit.cascadeId, edit);
      if (edit.host) edit.host.inert = true;
    }
  }

  function retryComposerRecoveries(cascadeId = '') {
    for (const [id, record] of composerRecoveries) {
      if (cascadeId && id !== cascadeId) continue;
      if (restoreComposerHome(record, record.restoreDraft !== false)) composerRecoveries.delete(id);
    }
    return cascadeId ? !composerRecoveries.has(cascadeId) : true;
  }

  function suspendEdit({ restoreDraft = true } = {}) {
    const current = pendingEdit;
    if (!current) return null;
    const record = preserveEdit(
      current,
      bridge.snapshotEditorState(current.editor),
      [...(current.box?.getMediaAttachments?.() || [])]
    );
    endInlineEdit(current, restoreDraft);
    return record;
  }

  function cancelEdit({ restoreDraft = true } = {}) {
    const current = pendingEdit;
    if (!current) return false;
    suspendedEdits.delete(current.cascadeId);
    endInlineEdit(current, restoreDraft);
    return true;
  }

  function mountInlineEdit(edit) {
    const t = copy();
    const host = document.createElement('div');
    host.className = 'ag-pt-inline-edit-host';
    host.setAttribute('data-ag-pt-inline-edit-host', '1');
    host.setAttribute('data-testid', 'ag-pt-inline-edit-host');
    host.setAttribute('data-ag-plugin-ui', '1');
    host.setAttribute('data-ag-no-i18n', '1');

    const banner = document.createElement('div');
    banner.className = 'ag-pt-edit-banner';
    banner.setAttribute('data-testid', 'ag-pt-edit-banner');
    const title = document.createElement('span');
    title.className = 'ag-pt-edit-title';
    title.textContent = t.editTitle;
    const hint = document.createElement('span');
    hint.className = 'ag-pt-edit-hint';
    hint.textContent = t.editHint;
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'ag-pt-edit-btn';
    cancel.setAttribute('data-ag-pt-edit-cancel', '1');
    cancel.textContent = t.cancel;
    const send = document.createElement('button');
    send.type = 'button';
    send.className = 'ag-pt-edit-btn is-primary';
    send.setAttribute('data-ag-pt-edit-send', '1');
    send.textContent = t.send;
    banner.append(title, hint, cancel, send);
    const status = document.createElement('div');
    status.className = 'ag-pt-edit-status';
    status.setAttribute('role', 'status');
    status.setAttribute('data-ag-pt-edit-status', '1');
    host.append(banner, status);

    const actions = edit.element.querySelector?.('[data-testid="user-message-actions"]');
    if (actions?.parentNode === edit.element) edit.element.insertBefore(host, actions);
    else edit.element.appendChild(host);
    host.appendChild(edit.inputBox);
    edit.element.setAttribute('data-ag-pt-editing-target', '1');
    edit.host = host;
    edit.banner = banner;
    edit.status = status;
    edit.sendButton = send;
    pendingEdit = edit;

    host.addEventListener(
      'keydown',
      (event) => {
        if (pendingEdit !== edit) return;
        if (event.key === 'Escape' && !event.defaultPrevented && !hasOpenPopup()) {
          event.preventDefault();
          event.stopImmediatePropagation?.();
          event.stopPropagation();
          cancelEdit();
          edit.editor?.focus?.();
          return;
        }
        if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
        if (!event.target?.closest?.('[contenteditable="true"]')) return;
        if (event.shiftKey || event.altKey || hasOpenPopup()) return;
        const hasMod = Boolean(event.ctrlKey) !== Boolean(event.metaKey);
        const plainEnter = !event.ctrlKey && !event.metaKey;
        const modRequired = requiresModEnter(event.target, edit.inputBox);
        if (!hasMod && !(plainEnter && !modRequired)) return;
        event.preventDefault();
        event.stopImmediatePropagation?.();
        event.stopPropagation();
        void submitEdit();
      },
      true
    );
    host.addEventListener(
      'click',
      (event) => {
        if (pendingEdit !== edit) return;
        if (event.target?.closest?.('[data-ag-pt-edit-cancel]')) {
          event.preventDefault();
          event.stopImmediatePropagation?.();
          event.stopPropagation();
          cancelEdit();
          return;
        }
        const nativeSend = event.target?.closest?.(
          '[data-ag-pt-edit-send], [data-testid="send-button"], button[aria-label="Send message"], button[aria-label="发送消息"]'
        );
        if (nativeSend && !nativeSend.disabled) {
          event.preventDefault();
          event.stopImmediatePropagation?.();
          event.stopPropagation();
          void submitEdit();
        }
      },
      true
    );

    setTimeout(() => {
      if (pendingEdit === edit) edit.editor?.focus?.();
      host.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    }, 0);
    return edit;
  }

  async function beginEdit(element) {
    const t = copy();
    if (!prefs.edit || disposed || element?.isConnected === false) throw new Error(t.editUnavailable);
    const message = bridge.getUserMessage(element);
    if (!message) throw new Error(t.unsupported);
    const stepIndex = bridge.getStepIndex(message.metadata);
    if (stepIndex < 0) throw new Error(t.unsupported);
    if (editSubmissions.has(message.cascadeId) || bridge.isMessageEditBusy?.(message.cascadeId, element)) {
      throw new Error(t.editBusy);
    }
    if (pendingEdit?.cascadeId === message.cascadeId && pendingEdit.stepIndex === stepIndex) {
      pendingEdit.editor?.focus?.();
      return pendingEdit;
    }
    if (!pendingEdit && suspendedEdits.get(message.cascadeId)?.stepIndex === stepIndex) {
      const resumed = tryResumeSuspendedEdit();
      if (resumed) return resumed;
      throw new Error(t.editUnavailable);
    }
    const request = {};
    openEditRequest = request;
    const route = location.pathname;
    let { chat, box, editor, inputBox, view } = bridge.getComposer(element);
    if (!chat || !box || !editor || !inputBox || !view) throw new Error(t.unsupported);
    if (chat.stepHandler?.isViewOnlyMode?.()) throw new Error(t.unsupported);

    const media = await bridge.hydrateMedia(message.step.media, chat.stepHandler);
    if (
      openEditRequest !== request ||
      disposed ||
      !prefs.edit ||
      element.isConnected === false ||
      route !== location.pathname
    ) {
      return null;
    }
    if (editSubmissions.has(message.cascadeId) || bridge.isMessageEditBusy?.(message.cascadeId, element)) {
      throw new Error(t.editBusy);
    }
    if (pendingEdit) {
      if (pendingEdit.cascadeId === message.cascadeId) cancelEdit({ restoreDraft: true });
      else suspendEdit({ restoreDraft: true });
    }
    if (!retryComposerRecoveries(message.cascadeId)) throw new Error(t.editUnavailable);
    ({ chat, box, editor, inputBox, view } = bridge.getComposer(element));
    if (!chat || !box || !editor || !inputBox || !view || inputBox.isConnected === false) {
      throw new Error(t.editUnavailable);
    }

    const prior = suspendedEdits.get(message.cascadeId);
    const savedSnapshot = prior?.savedSnapshot || bridge.snapshotEditorState(editor);
    const savedMedia = prior?.savedMedia || [...(box.getMediaAttachments?.() || [])];
    suspendedEdits.delete(message.cascadeId);
    bridge.setEditorItems(editor, message.step.items || []);
    try {
      box.setMediaAttachments?.(media);
    } catch (e) {}
    try {
      chat.restoreReviewComments?.({
        cascadeId: message.cascadeId,
        comments: message.step
      });
    } catch (e) {}

    return mountInlineEdit({
      cascadeId: message.cascadeId,
      stepIndex,
      originalItems: Array.isArray(message.step.items) ? message.step.items : [],
      element,
      chat,
      box,
      editor,
      inputBox,
      view,
      homeParent: inputBox.parentElement,
      homeNext: inputBox.nextSibling,
      savedSnapshot,
      savedMedia,
      comments: {
        artifactComments: message.step.artifactComments || [],
        fileDiffComments: message.step.fileDiffComments || [],
        fileComments: message.step.fileComments || []
      },
      optimistic: bridge.findProvider(element, (value) => typeof value?.applyOptimisticRevert === 'function'),
      service: bridge.getService(element),
      homeRoute: route,
      route: location.pathname
    });
  }

  function reportEditFeedback(edit, message, tone = 'error') {
    if (!message) return;
    try {
      if (edit?.status) edit.status.textContent = message;
    } catch (e) {}
    showToast(message, tone);
  }

  async function submitEdit() {
    const edit = pendingEdit;
    if (!edit || edit.submitting) return false;
    const t = copy();
    const text = bridge.extractEditorText(edit.editor);
    const media = [...(edit.box?.getMediaAttachments?.() || [])];
    if (!text && !media.length) {
      showToast(t.empty, 'warning');
      edit.editor?.focus?.();
      return false;
    }
    if (editSubmissions.has(edit.cascadeId)) return false;
    if (bridge.isMessageEditBusy?.(edit.cascadeId, edit.element)) {
      reportEditFeedback(edit, t.editBusy);
      edit.editor?.focus?.();
      return false;
    }
    const editSnapshot = bridge.snapshotEditorState(edit.editor);
    const nextItems = bridge.replaceText(edit.originalItems, text);
    edit.submitting = true;
    edit.sendButton.disabled = true;
    edit.banner?.classList?.add('is-submitting');
    editSubmissions.add(edit.cascadeId);
    endInlineEdit(edit, true);

    const optimistic = edit.optimistic?.applyOptimisticRevert?.(edit.cascadeId, edit.stepIndex - 1);
    let reverted = false;
    try {
      try {
        await edit.service?.cancelCascadeInvocation?.({ cascadeId: edit.cascadeId });
      } catch (e) {}
      await edit.chat.stepHandler.revertToIndex(edit.cascadeId, edit.stepIndex - 1, {
        conversationOnly: true
      });
      reverted = true;
      await edit.chat.sendMessage({
        type: 1,
        cascadeId: edit.cascadeId,
        items: nextItems,
        media,
        resend: 'edit',
        commentOverrides: edit.comments
      });
      showToast(t.sent, 'success');
      return true;
    } catch (error) {
      if (reverted) {
        // 旧消息已经回退，发送失败时把编辑后的内容放回底部输入框，避免草稿丢失。
        const draft = { ...edit, savedSnapshot: editSnapshot, savedMedia: media, restoreDraft: true };
        if (!restoreComposerHome(draft, true)) composerRecoveries.set(edit.cascadeId, draft);
        else composerRecoveries.delete(edit.cascadeId);
        showToast(t.sendFailed, 'error');
      } else {
        preserveEdit(edit, editSnapshot, media);
        showToast(t.editRevertFailed, 'error');
        setTimeout(() => {
          if (!disposed && prefs.edit) tryResumeSuspendedEdit();
        }, 0);
      }
      return false;
    } finally {
      editSubmissions.delete(edit.cascadeId);
      optimistic?.dispose?.();
    }
  }

  function ensureEditButtons() {
    for (const user of document.querySelectorAll('[data-testid="user-input-step"]')) {
      const actions = user.querySelector('[data-testid="user-message-actions"]');
      if (!actions) continue;
      const existing = actions.querySelector('[data-ag-pt-edit-button]');
      if (existing) {
        existing.setAttribute('aria-label', copy().editMessage);
        existing.setAttribute('title', copy().editMessage);
        continue;
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'ag-pt-edit-message-button';
      button.setAttribute('data-ag-pt-edit-button', '1');
      button.setAttribute('data-ag-plugin-ui', '1');
      button.setAttribute('aria-label', copy().editMessage);
      button.setAttribute('title', copy().editMessage);
      button.innerHTML = EDIT_SVG;
      button.addEventListener('click', async (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (button.disabled) return;
        button.disabled = true;
        try {
          await beginEdit(user);
        } catch (error) {
          showToast(error.message || copy().unsupported, 'error');
        } finally {
          button.disabled = false;
        }
      });
      actions.appendChild(button);
    }
  }

  function tryResumeSuspendedEdit() {
    if (pendingEdit || !prefs.edit) return;
    const id = currentConversationId();
    const record = id ? suspendedEdits.get(id) : null;
    if (!record) return;
    const element = [...document.querySelectorAll('[data-testid="user-input-step"]')].find((candidate) => {
      const message = bridge.getUserMessage(candidate);
      return message && message.cascadeId === id && bridge.getStepIndex(message.metadata) === record.stepIndex;
    });
    if (!element) return;
    if (editSubmissions.has(id) || bridge.isMessageEditBusy?.(id, element)) return;
    if (!retryComposerRecoveries(id)) return;
    const { chat, box, editor, inputBox, view } = bridge.getComposer(element);
    if (!chat || !box || !editor || !inputBox || !view) return;
    suspendedEdits.delete(id);
    const savedSnapshot = bridge.snapshotEditorState(editor);
    if (!bridge.applyEditorSnapshot(editor, record.editSnapshot)) return;
    try {
      box.setMediaAttachments?.(record.editMedia || []);
    } catch (e) {
      bridge.applyEditorSnapshot(editor, savedSnapshot);
      return;
    }
    return mountInlineEdit({
      cascadeId: id,
      stepIndex: record.stepIndex,
      originalItems: record.originalItems || [],
      element,
      chat,
      box,
      editor,
      inputBox,
      view,
      homeParent: inputBox.parentElement,
      homeNext: inputBox.nextSibling,
      savedSnapshot: record.savedSnapshot,
      savedMedia: record.savedMedia,
      comments: record.comments,
      optimistic: bridge.findProvider(element, (value) => typeof value?.applyOptimisticRevert === 'function'),
      service: bridge.getService(element),
      homeRoute: record.route || location.pathname,
      route: location.pathname
    });
  }

  function reconcilePendingEdit() {
    if (!pendingEdit) return;
    if (!pendingEdit.host?.isConnected || !pendingEdit.element?.isConnected) {
      suspendEdit({ restoreDraft: pendingEdit.route === location.pathname });
    }
  }

  function cleanupEditUi() {
    composerRecoveries.clear();
    openEditRequest = null;
    for (const node of document.querySelectorAll(
      '[data-ag-pt-edit-button], [data-ag-pt-inline-edit-host]'
    )) {
      node.remove();
    }
    for (const node of document.querySelectorAll('[data-ag-pt-editing-target]')) {
      node.removeAttribute('data-ag-pt-editing-target');
    }
  }

  // ----------------------------------------------------------------- settings

  function findAppearanceCard() {
    const nativeCard = document.querySelector('[role="dialog"] #theme .agy-card');
    if (nativeCard) return nativeCard;
    const loose = document.querySelector('#theme .agy-card');
    if (loose) return loose;
    const groups = document.querySelectorAll('.agy-card [data-slot="toggle-group"]');
    for (const group of groups) {
      if (/主题|外观|Appearance|Theme/i.test(group.closest('.agy-card')?.textContent || '')) {
        return group.closest('.agy-card');
      }
    }
    return null;
  }

  function buildSettingRow(rowClassName, label, description, key, checked, onToggle) {
    const row = document.createElement('div');
    row.setAttribute('data-ag-pt-setting-row', key);
    row.setAttribute('data-ag-plugin-ui', '1');
    row.setAttribute('data-ag-no-i18n', '1');
    row.className = rowClassName;
    const left = document.createElement('div');
    left.className = 'flex-1 flex flex-col gap-0.5';
    const labelNode = document.createElement('span');
    labelNode.setAttribute('data-ag-pt-setting-label', key);
    labelNode.textContent = label;
    const descriptionNode = document.createElement('span');
    descriptionNode.className = 'ag-sb-row-desc';
    descriptionNode.setAttribute('data-ag-pt-setting-desc', key);
    descriptionNode.textContent = description;
    left.append(labelNode, descriptionNode);
    const right = document.createElement('div');
    right.className = 'shrink-0 flex items-center';
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'ag-pt-switch';
    toggle.setAttribute('role', 'switch');
    // 复用侧栏设置里的 switch 组件样式，避免两套开关几何尺寸不一致
    toggle.setAttribute('data-ag-sb-switch', `pt-${key}`);
    toggle.setAttribute('data-ag-pt-setting-switch', key);
    toggle.setAttribute('aria-checked', String(Boolean(checked)));
    toggle.setAttribute('aria-label', label);
    toggle.innerHTML = '<span class="ag-sb-switch-thumb"></span>';
    toggle.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      onToggle();
    });
    right.appendChild(toggle);
    row.append(left, right);
    return row;
  }

  // select 型设置行（如“默认文件打开方式”）：右侧是显示当前值的下拉触发按钮，
  // 点击弹出复用 ag-it-file-menu 样式的选项菜单。
  function buildSelectRow(rowClassName, key, spec) {
    const row = document.createElement('div');
    row.setAttribute('data-ag-pt-setting-row', key);
    row.setAttribute('data-ag-plugin-ui', '1');
    row.setAttribute('data-ag-no-i18n', '1');
    row.className = rowClassName;
    const left = document.createElement('div');
    left.className = 'flex-1 flex flex-col gap-0.5';
    const labelNode = document.createElement('span');
    labelNode.setAttribute('data-ag-pt-setting-label', key);
    labelNode.textContent = spec.label;
    const descriptionNode = document.createElement('span');
    descriptionNode.className = 'ag-sb-row-desc';
    descriptionNode.setAttribute('data-ag-pt-setting-desc', key);
    descriptionNode.textContent = spec.description;
    left.append(labelNode, descriptionNode);
    const right = document.createElement('div');
    right.className = 'shrink-0 flex items-center';
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'ag-pt-select-trigger';
    trigger.setAttribute('data-ag-pt-setting-select', key);
    trigger.setAttribute('aria-haspopup', 'menu');
    trigger.setAttribute('aria-label', spec.label);
    trigger.innerHTML = '<span class="ag-pt-select-value"></span><span class="ag-pt-select-chevron">⌄</span>';
    trigger.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      openSelectMenu(trigger, spec);
    });
    right.appendChild(trigger);
    row.append(left, right);
    return row;
  }

  function selectOptionsOf(spec) {
    let options;
    try {
      options = spec.options?.();
    } catch (e) {
      options = null;
    }
    if (options && typeof options.then === 'function') {
      // options() 可能返回 Promise（应用列表在检测中）；就绪后刷新触发按钮文案
      void options.then((list) => {
        window.__agForestPowerToolsSync?.();
        return list;
      });
      return null;
    }
    return Array.isArray(options) ? options : null;
  }

  function openSelectMenu(trigger, spec) {
    const t = copy();
    // 同一时间只保留一个下拉菜单
    document.querySelector('.ag-pt-select-menu')?.remove();
    const menu = document.createElement('div');
    menu.className = 'ag-it-file-menu ag-pt-select-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('data-ag-plugin-ui', '1');
    menu.setAttribute('data-ag-no-i18n', '1');
    const buildItems = (options) => {
      for (const node of [...menu.children]) node.remove();
      if (!options.length) {
        const empty = document.createElement('div');
        empty.className = 'ag-it-file-menu-empty';
        empty.textContent = t.selectUnavailable;
        menu.appendChild(empty);
        return;
      }
      for (const option of options) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'ag-it-file-menu-item';
        button.setAttribute('role', 'menuitem');
        button.innerHTML = `<span>${option.label}</span>`;
        if (option.value === spec.value?.()) {
          const check = document.createElement('span');
          check.className = 'ag-it-file-menu-check';
          check.setAttribute('aria-hidden', 'true');
          check.textContent = '✓';
          button.appendChild(check);
        }
        button.addEventListener('click', () => {
          closeSelectMenu();
          spec.onChange?.(option.value);
        });
        menu.appendChild(button);
      }
    };
    const options = selectOptionsOf(spec);
    if (options) {
      buildItems(options);
    } else {
      const loading = document.createElement('div');
      loading.className = 'ag-it-file-menu-empty';
      loading.textContent = t.selectLoading;
      menu.appendChild(loading);
    }
    document.body.appendChild(menu);
    const rect = trigger.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const left = Math.max(8, Math.min(rect.right - menuRect.width, window.innerWidth - menuRect.width - 8));
    const top = Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - menuRect.height - 8));
    Object.assign(menu.style, { left: `${left}px`, top: `${top}px` });
    const abort = typeof AbortController === 'function' ? new AbortController() : null;
    const signal = abort?.signal;
    document.addEventListener('pointerdown', (event) => {
      if (event.target?.closest?.('.ag-pt-select-menu') || event.target?.closest?.('[data-ag-pt-setting-select]')) return;
      closeSelectMenu();
    }, { capture: true, signal });
    document.addEventListener('scroll', closeSelectMenu, { capture: true, signal });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') closeSelectMenu();
    }, { capture: true, signal });
    window.addEventListener('blur', closeSelectMenu, { signal });
  }

  function closeSelectMenu() {
    document.querySelector('.ag-pt-select-menu')?.remove();
  }

  function ensureSettingsRows() {
    const card = findAppearanceCard();
    if (!card) return false;
    const t = copy();
    const rowClassName =
      card.firstElementChild?.className || 'py-2 px-3 w-full bg-transparent flex justify-between gap-4 items-center';
    if (!card.querySelector('[data-ag-pt-setting-row="branch"]')) {
      card.appendChild(
        buildSettingRow(
          rowClassName,
          t.branchSetting,
          t.branchSettingDesc,
          'branch',
          prefs.branch,
          () => setPrefs({ branch: !prefs.branch })
        )
      );
    }
    if (!card.querySelector('[data-ag-pt-setting-row="edit"]')) {
      card.appendChild(
        buildSettingRow(
          rowClassName,
          t.editSetting,
          t.editSettingDesc,
          'edit',
          prefs.edit,
          () => setPrefs({ edit: !prefs.edit })
        )
      );
    }
    if (!card.querySelector('[data-ag-pt-setting-row="gitBar"]')) {
      card.appendChild(
        buildSettingRow(
          rowClassName,
          t.gitSetting,
          t.gitSettingDesc,
          'gitBar',
          prefs.gitBar,
          () => setPrefs({ gitBar: !prefs.gitBar })
        )
      );
    }
    for (const [key, spec] of externalSettings) {
      let row = card.querySelector(`[data-ag-pt-setting-row="${key}"]`);
      if (!row) {
        row =
          spec.type === 'select'
            ? buildSelectRow(rowClassName, key, spec)
            : buildSettingRow(
                rowClassName,
                spec.label,
                spec.description,
                key,
                spec.checked?.() !== false,
                () => spec.onToggle?.()
              );
        card.appendChild(row);
      } else {
        const label = row.querySelector(`[data-ag-pt-setting-label="${key}"]`);
        const description = row.querySelector(`[data-ag-pt-setting-desc="${key}"]`);
        if (label && label.textContent !== spec.label) label.textContent = spec.label;
        if (description && description.textContent !== spec.description) description.textContent = spec.description;
      }
    }
    syncSettingsRows();
    return true;
  }

  function syncSettingsRows() {
    const t = copy();
    // 设置面板的 DOM 变动会频繁触发 enhance；同值 setAttribute 仍会让浏览器
    // 失效整棵样式树，弹窗打开时必须跳过没有变化的写入。
    for (const key of ['branch', 'edit', 'gitBar']) {
      const toggle = document.querySelector(`[data-ag-pt-setting-switch="${key}"]`);
      const next = String(Boolean(prefs[key]));
      if (toggle && toggle.getAttribute('aria-checked') !== next) {
        toggle.setAttribute('aria-checked', next);
      }
    }
    for (const [key, spec] of externalSettings) {
      if (spec.type === 'select') {
        // select 行没有开关，同步的是触发按钮上的当前值文案
        const valueSpan = document.querySelector(
          `[data-ag-pt-setting-select="${key}"] .ag-pt-select-value`
        );
        const options = selectOptionsOf(spec);
        const current = options ? options.find((option) => option.value === spec.value?.()) : null;
        const next = current?.label || t.selectUnavailable;
        if (valueSpan && valueSpan.textContent !== next) valueSpan.textContent = next;
        continue;
      }
      const toggle = document.querySelector(`[data-ag-pt-setting-switch="${key}"]`);
      const next = String(Boolean(spec.checked?.()));
      if (toggle && toggle.getAttribute('aria-checked') !== next) {
        toggle.setAttribute('aria-checked', next);
      }
    }
  }

  function registerSetting(spec) {
    if (!spec?.key || typeof spec.label !== 'string') return () => {};
    if (externalSettings.has(spec.key)) {
      externalSettings.set(spec.key, spec);
      ensureSettingsRows();
      return () => {};
    }
    externalSettings.set(spec.key, spec);
    ensureSettingsRows();
    return () => {
      if (externalSettings.get(spec.key) !== spec) return;
      externalSettings.delete(spec.key);
      document.querySelector(`[data-ag-pt-setting-row="${spec.key}"]`)?.remove();
    };
  }

  // ------------------------------------------------------------- user card

  // 移植 agy-powertools 的账号切换器触发器（AccountSwitcher trigger）的展示部分：
  // 侧栏底部的系统设置按钮替换为头像 + 名称 + 套餐标签 + 邮箱；点击打开账号面板
  // （见下方 account switcher 段），本地桥不可用时退回打开宿主系统设置。
  function planFamilyOf(tier) {
    const value = `${tier?.name || ''} ${tier?.id || ''}`;
    if (/ultra/i.test(value)) return 'ultra';
    if (/\bpro\b/i.test(value)) return 'pro';
    if (/plus/i.test(value)) return 'plus';
    if (/team/i.test(value)) return 'team';
    if (/free/i.test(value)) return 'free';
    return 'unknown';
  }

  function shortPlanLabel(tier) {
    const family = planFamilyOf(tier);
    if (family === 'ultra') return 'Ultra';
    if (family === 'pro') return 'Pro';
    if (family === 'plus') return 'Plus';
    if (family === 'team') return 'Team';
    if (family === 'free') return 'Free';
    return tier?.name || '-';
  }

  function updateUserCardContent(card, user, ariaLabel) {
    const family = planFamilyOf(user.tier);
    card.setAttribute('data-plan', family);
    let avatar = card.querySelector('.ag-pt-user-avatar');
    if (!avatar) {
      avatar = document.createElement('span');
      avatar.className = 'ag-pt-user-avatar';
      card.prepend(avatar);
    }
    const initial = (user.name || user.email || 'A').trim().slice(0, 1).toUpperCase() || 'A';
    if (avatar.getAttribute('data-photo') !== (user.avatarUrl ? '1' : '')) {
      avatar.replaceChildren();
      if (user.avatarUrl) {
        const image = document.createElement('img');
        image.src = user.avatarUrl;
        image.alt = '';
        avatar.setAttribute('data-photo', '1');
        avatar.setAttribute('data-plan', family);
        avatar.append(image);
      } else {
        avatar.removeAttribute('data-photo');
        avatar.setAttribute('data-plan', family);
        avatar.textContent = initial;
      }
    } else if (user.avatarUrl) {
      avatar.setAttribute('data-plan', family);
    }
    let nameNode = card.querySelector('.ag-pt-user-name');
    if (!nameNode) {
      nameNode = document.createElement('span');
      nameNode.className = 'ag-pt-user-name';
      const textNode = document.createElement('span');
      textNode.className = 'ag-pt-user-name-text';
      const planNode = document.createElement('span');
      planNode.className = 'ag-pt-user-plan';
      nameNode.append(textNode, planNode);
      const meta = card.querySelector('.ag-pt-user-meta');
      const email = card.querySelector('.ag-pt-user-email');
      if (meta) meta.insertBefore(nameNode, email || null);
    }
    const text = nameNode.querySelector('.ag-pt-user-name-text');
    if (text && text.textContent !== user.name) text.textContent = user.name || user.email;
    const plan = nameNode.querySelector('.ag-pt-user-plan');
    if (plan) {
      plan.setAttribute('data-plan', family);
      if (plan.textContent !== shortPlanLabel(user.tier)) plan.textContent = shortPlanLabel(user.tier);
    }
    const email = card.querySelector('.ag-pt-user-email');
    if (email && email.textContent !== user.email) email.textContent = user.email;
    if (card.getAttribute('aria-label') !== ariaLabel) card.setAttribute('aria-label', ariaLabel);
  }

  function ensureUserCard() {
    const settingsButton = document.querySelector('[data-testid="settings-button"]');
    if (!settingsButton) return;
    const row = settingsButton.parentElement;
    if (!row) return;
    const user = bridge.getUserStatus?.();
    if (!user) {
      // 未登录或数据未就绪：保持宿主原按钮，等待下一次 enhance。
      if (row.hasAttribute('data-ag-pt-user-host')) {
        row.removeAttribute('data-ag-pt-user-host');
        row.querySelector('[data-ag-pt-user-card]')?.remove();
      }
      return;
    }
    const t = copy();
    let card = row.querySelector(':scope > [data-ag-pt-user-card]');
    if (!card) {
      card = document.createElement('button');
      card.type = 'button';
      card.className = 'ag-pt-user-card';
      card.setAttribute('data-ag-pt-user-card', '1');
      card.setAttribute('data-ag-plugin-ui', '1');
      card.setAttribute('data-ag-no-i18n', '1');
      const meta = document.createElement('span');
      meta.className = 'ag-pt-user-meta';
      const email = document.createElement('span');
      email.className = 'ag-pt-user-email';
      meta.append(email);
      card.append(meta);
      card.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (window.__AG_FOREST_FILE_BRIDGE__?.port) {
          toggleAccountsPopover(card);
          return;
        }
        document.querySelector('[data-testid="settings-button"]')?.click();
      });
      row.prepend(card);
    }
    row.setAttribute('data-ag-pt-user-host', '1');
    updateUserCardContent(card, user, t.userCardAria);
  }

  function cleanupUserCard() {
    for (const row of document.querySelectorAll('[data-ag-pt-user-host]')) {
      row.removeAttribute('data-ag-pt-user-host');
      row.querySelector('[data-ag-pt-user-card]')?.remove();
    }
  }

  // ------------------------------------------------------------- account switcher

  // 上游 agy-powertools AccountSwitcher 的纯 DOM 版本。账号库与凭据备份在皮肤
  // daemon（daemon/agy/*，自 agy-powertools 移植），经由 file-bridge 的 accounts.*
  // RPC 访问；切换采用其延迟重启机制：等 Antigravity 退出后由 relaunch-worker
  // 写入目标凭据再拉起。弹层样式复用 git popover 的 .ag-pt-git-* 类。
  const PENDING_ADD_KEY = 'ag-pt-pending-account-add';
  // 用户点了“登录新账号”后，需等其手动完成退出+登录；跨重启保留 2 小时后作废。
  const PENDING_ADD_TTL_MS = 2 * 60 * 60 * 1000;
  const ACCOUNT_SYNC_TTL_MS = 12000;

  let accountsSnapshot = null;
  let accountsFetchedAt = 0;
  let accountsLoading = false;
  let accountsError = '';
  let accountsBusy = '';
  let accountsExpandedId = '';
  let accountsPopover = null;
  let accountsTrigger = null;

  // 与 gitRpc 同一通道（file-bridge /rpc），仅超时更长（切换含等进程退出）。
  function accountsRpc(method, extra = {}) {
    return gitRpc(method, extra, 30000);
  }

  function readPendingAdd() {
    try {
      const value = JSON.parse(window.localStorage.getItem(PENDING_ADD_KEY) || 'null');
      return value && typeof value === 'object' ? value : null;
    } catch (e) {
      return null;
    }
  }

  function writePendingAdd(value) {
    try {
      if (value) window.localStorage.setItem(PENDING_ADD_KEY, JSON.stringify(value));
      else window.localStorage.removeItem(PENDING_ADD_KEY);
    } catch (e) {}
  }

  function buildAccountSnapshot(user) {
    return {
      email: user?.email || '',
      name: user?.name || '',
      avatarUrl: user?.avatarUrl || '',
      tier: user?.tier || null,
      groups: null,
      availableModels: null
    };
  }

  function refreshAccounts() {
    accountsLoading = true;
    return accountsRpc('accounts.list')
      .then((res) => {
        if (res && res.ok !== false) {
          accountsSnapshot = res;
          accountsFetchedAt = Date.now();
          accountsError = '';
        }
      })
      .catch((e) => {
        accountsError = e?.message || copy().accountsLoadFailed;
      })
      .finally(() => {
        accountsLoading = false;
        if (accountsPopover?.isConnected) renderAccountsBody();
      });
  }

  // 每次同步把页面上的当前登录态上报给 daemon：daemon 以真实钥匙串凭据为准，
  // 登记/更新账号并检测切换回执。存在 pending-add 时，检测到登录邮箱变化即自动
  // 调 completeAdd 收录新账号（对应 agy 的“登录新账号”流程）。
  function maybeSyncAccounts() {
    if (disposed || !window.__AG_FOREST_FILE_BRIDGE__?.port) return Promise.resolve();
    const user = bridge.getUserStatus?.();
    if (!user?.email) return Promise.resolve();
    const pending = readPendingAdd();
    if (pending && Date.now() - (pending.at || 0) > PENDING_ADD_TTL_MS) writePendingAdd(null);
    if (accountsLoading || (!pending && Date.now() - accountsFetchedAt < ACCOUNT_SYNC_TTL_MS)) {
      return Promise.resolve();
    }
    accountsLoading = true;
    let chain = accountsRpc('accounts.syncActive', { snapshot: buildAccountSnapshot(user) })
      .then((res) => {
        if (res && res.ok !== false) {
          accountsSnapshot = res;
          accountsFetchedAt = Date.now();
          accountsError = '';
        }
      })
      .catch(() => {});
    if (pending?.prevEmail && user.email && String(pending.prevEmail).toLowerCase() !== String(user.email).toLowerCase()) {
      chain = chain.then(() => accountsRpc('accounts.completeAdd', {
        email: user.email,
        prevEmail: pending.prevEmail,
        prevCredHash: pending.prevCredHash || '',
        prevRefreshHash: pending.prevRefreshHash || ''
      }).then((res) => {
        if (res && res.ok !== false) writePendingAdd(null);
      }).catch(() => {}));
    }
    return chain.finally(() => {
      accountsLoading = false;
      if (accountsPopover?.isConnected) renderAccountsBody();
    });
  }

  async function startAddAccount() {
    const t = copy();
    const user = bridge.getUserStatus?.();
    if (!user?.email) {
      showToast(t.accountsLoadFailed);
      return;
    }
    try {
      const res = await accountsRpc('accounts.prepareAdd', {});
      if (res && res.ok !== false) {
        writePendingAdd({
          prevEmail: user.email,
          prevCredHash: res.prevCredHash || '',
          prevRefreshHash: res.prevRefreshHash || '',
          at: Date.now()
        });
        if (accountsPopover?.isConnected) renderAccountsBody();
      }
    } catch (e) {
      showToast(e?.message || t.accountsSwitchFailed);
    }
  }

  async function switchAccount(account) {
    if (accountsBusy) return;
    if (account.id === accountsSnapshot?.activeId) {
      closeAccountsPopover();
      return;
    }
    const t = copy();
    accountsBusy = account.id;
    renderAccountsBody();
    try {
      const res = await accountsRpc('accounts.switch', { accountId: account.id });
      if (res && res.ok !== false) {
        closeAccountsPopover();
        showToast(res?.manualRestartRequired ? t.accountsManualRestart : t.accountsRelaunchHint, 'ok');
      }
    } catch (e) {
      showToast(e?.message || t.accountsSwitchFailed);
      accountsBusy = '';
      renderAccountsBody();
    } finally {
      if (accountsBusy === account.id) accountsBusy = '';
    }
  }

  async function patchAccount(method, extra = {}) {
    if (accountsBusy) return;
    accountsBusy = method;
    try {
      await accountsRpc(method, extra);
      await refreshAccounts();
    } catch (e) {
      showToast(e?.message || copy().accountsSwitchFailed);
    } finally {
      if (accountsBusy === method) accountsBusy = '';
    }
  }

  function accountsActionsRow(account, isActive) {
    const t = copy();
    const row = document.createElement('div');
    row.className = 'ag-pt-acct-actions';
    const rename = document.createElement('button');
    rename.type = 'button';
    rename.className = 'ag-pt-acct-action';
    rename.textContent = t.accountsRename;
    rename.addEventListener('click', (event) => {
      event.stopPropagation();
      const alias = window.prompt(t.accountsAliasPrompt, account.alias || '');
      if (alias === null) return;
      void patchAccount('accounts.rename', { accountId: account.id, alias: alias.trim() });
    });
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'ag-pt-acct-action';
    toggle.textContent = account.disabled ? t.accountsEnable : t.accountsDisable;
    toggle.addEventListener('click', (event) => {
      event.stopPropagation();
      void patchAccount('accounts.setDisabled', { accountId: account.id, disabled: !account.disabled });
    });
    row.append(rename, toggle);
    if (!isActive) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'ag-pt-acct-action';
      remove.setAttribute('data-tone', 'error');
      remove.textContent = t.accountsRemove;
      remove.addEventListener('click', (event) => {
        event.stopPropagation();
        if (!window.confirm(t.accountsRemoveConfirm)) return;
        void patchAccount('accounts.remove', { accountId: account.id });
      });
      row.appendChild(remove);
    }
    return row;
  }

  function renderAccountsBody() {
    const body = accountsPopover?.querySelector('[data-ag-pt-acct-list]');
    if (!body) return;
    const t = copy();
    const accounts = Array.isArray(accountsSnapshot?.accounts) ? accountsSnapshot.accounts : [];
    const activeId = accountsSnapshot?.activeId || '';
    body.innerHTML = '';
    if (accountsError) {
      const notice = document.createElement('div');
      notice.className = 'ag-pt-git-pop-notice';
      notice.setAttribute('data-tone', 'error');
      notice.setAttribute('role', 'alert');
      notice.textContent = accountsError;
      body.appendChild(notice);
    }
    if (accountsLoading && !accountsSnapshot) {
      const empty = document.createElement('div');
      empty.className = 'ag-pt-git-pop-empty';
      empty.textContent = t.gitLoading;
      body.appendChild(empty);
      return;
    }
    if (!accountsLoading && !accounts.length) {
      const empty = document.createElement('div');
      empty.className = 'ag-pt-git-pop-empty';
      empty.textContent = t.accountsNoAccounts;
      body.appendChild(empty);
      return;
    }
    for (const account of accounts) {
      const isActive = account.id === activeId;
      const busy = accountsBusy === account.id;
      const wrap = document.createElement('div');
      wrap.setAttribute('data-account-id', account.id);
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'ag-pt-git-branch-row';
      row.setAttribute('data-current', isActive ? 'true' : 'false');
      row.disabled = Boolean(accountsBusy);
      const initial = (account.alias || account.name || account.email || 'A').trim().slice(0, 1).toUpperCase() || 'A';
      const label = account.alias || account.name || account.email || account.id;
      row.innerHTML =
        `<span class="ag-pt-acct-avatar"${account.avatarUrl ? `><img src="${escapeHtml(account.avatarUrl)}" alt=""></span>` : `>${escapeHtml(initial)}</span>`}` +
        `<span class="ag-pt-git-branch-main"><span class="ag-pt-git-branch-title">${escapeHtml(label)}</span>` +
        `<span class="ag-pt-git-branch-sub">${escapeHtml(account.alias ? account.email : '')}</span></span>` +
        (account.disabled ? `<span class="ag-pt-git-tag">${escapeHtml(t.accountsDisabled)}</span>`
          : !account.hasCredential ? `<span class="ag-pt-git-tag">${escapeHtml(t.accountsNoCredential)}</span>` : '') +
        (busy ? `<span class="ag-pt-git-branch-right ag-pt-git-branch-busy">${escapeHtml(t.accountsSwitching)}</span>`
          : isActive ? `<span class="ag-pt-git-branch-right">${GIT_CHECK_SVG}</span>` : '');
      row.title = account.email;
      row.addEventListener('click', () => {
        if (isActive) {
          closeAccountsPopover();
          return;
        }
        void switchAccount(account);
      });
      wrap.appendChild(row);
      const actions = document.createElement('span');
      actions.className = 'ag-pt-acct-more';
      actions.setAttribute('role', 'button');
      actions.setAttribute('aria-label', t.accountsTitle);
      actions.textContent = '⋯';
      actions.addEventListener('click', (event) => {
        event.stopPropagation();
        accountsExpandedId = accountsExpandedId === account.id ? '' : account.id;
        renderAccountsBody();
      });
      row.appendChild(actions);
      if (accountsExpandedId === account.id) wrap.appendChild(accountsActionsRow(account, isActive));
      body.appendChild(wrap);
    }
  }

  function toggleAccountsPopover(card) {
    if (accountsPopover) {
      closeAccountsPopover();
      return;
    }
    openAccountsPopover(card);
  }

  function closeAccountsPopover() {
    accountsPopover?.remove();
    accountsPopover = null;
    accountsTrigger = null;
    accountsExpandedId = '';
    document.removeEventListener('pointerdown', onAccountsOutside, true);
    document.removeEventListener('scroll', onAccountsScroll, true);
  }

  function onAccountsOutside(event) {
    if (!accountsPopover) return;
    if (accountsPopover.contains(event.target) || accountsTrigger?.contains(event.target)) return;
    closeAccountsPopover();
  }

  function onAccountsScroll() {
    closeAccountsPopover();
  }

  function openAccountsPopover(card) {
    closeAccountsPopover();
    const t = copy();
    accountsTrigger = card;
    accountsError = '';
    accountsPopover = document.createElement('div');
    accountsPopover.className = 'ag-pt-git-pop agy-overlay surface-glass bg-card text-foreground';
    accountsPopover.setAttribute('data-ag-pt-acct-popover', '1');
    accountsPopover.setAttribute('role', 'dialog');
    accountsPopover.setAttribute('aria-label', t.accountsTitle);
    accountsPopover.setAttribute('data-ag-plugin-ui', '1');
    accountsPopover.setAttribute('data-ag-no-i18n', '1');
    const rect = card?.getBoundingClientRect?.();
    if (rect) {
      accountsPopover.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - 352))}px`;
      accountsPopover.style.bottom = `${Math.max(8, window.innerHeight - rect.top + 6)}px`;
    }
    const header = document.createElement('div');
    header.className = 'ag-pt-acct-head';
    header.textContent = t.accountsTitle;
    accountsPopover.appendChild(header);
    const pending = readPendingAdd();
    if (pending) {
      const hint = document.createElement('div');
      hint.className = 'ag-pt-acct-hint';
      hint.textContent = t.accountsAddingHint;
      accountsPopover.appendChild(hint);
    }
    const body = document.createElement('div');
    body.className = 'ag-pt-git-pop-body';
    body.setAttribute('data-ag-pt-acct-list', '1');
    accountsPopover.appendChild(body);
    const footer = document.createElement('div');
    footer.className = 'ag-pt-acct-footer';
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'ag-pt-acct-footer-btn';
    add.textContent = pending ? t.accountsCancelAdd : t.accountsAdd;
    add.addEventListener('click', () => {
      if (pending) {
        writePendingAdd(null);
        if (accountsPopover?.isConnected) renderAccountsBody();
        return;
      }
      void startAddAccount();
    });
    const settings = document.createElement('button');
    settings.type = 'button';
    settings.className = 'ag-pt-acct-footer-btn';
    settings.textContent = t.accountsOpenSettings;
    settings.addEventListener('click', () => {
      closeAccountsPopover();
      document.querySelector('[data-testid="settings-button"]')?.click();
    });
    footer.append(add, settings);
    accountsPopover.appendChild(footer);
    document.body.appendChild(accountsPopover);
    if (!accountsSnapshot && !accountsLoading) void refreshAccounts();
    else renderAccountsBody();
    document.addEventListener('pointerdown', onAccountsOutside, true);
    document.addEventListener('scroll', onAccountsScroll, true);
  }

  function cleanupAccounts() {
    closeAccountsPopover();
  }

  // ------------------------------------------------------------- composer git bar

  // 上游 agy-powertools ComposerGitPill 的纯 DOM 版本。Git 数据由皮肤 daemon
  // 的 git.context / git.branches / git.switch 提供（lib/git-context.mjs 迁移）。
  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) =>
      ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '"' ? '&quot;' : '&#39;'
    );
  }

  const GIT_CONTEXT_TTL_MS = 12000;
  const GIT_MONITOR_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="2" y="2.75" width="12" height="8.5" rx="1.5" stroke="currentColor" stroke-width="1.4"/><path d="M5.5 13.5h5M8 11.25v2.25" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
  const GIT_FOLDER_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2 4.5C2 3.67 2.67 3 3.5 3h2.6c.35 0 .68.14.92.39l.79.82c.19.19.44.29.71.29H12.5c.83 0 1.5.67 1.5 1.5v5.5c0 .83-.67 1.5-1.5 1.5h-9C2.67 13 2 12.33 2 11.5v-7Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>';
  const GIT_WORKTREE_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2 4.5C2 3.67 2.67 3 3.5 3h2.6c.35 0 .68.14.92.39l.79.82c.19.19.44.29.71.29H12.5c.83 0 1.5.67 1.5 1.5v5.5c0 .83-.67 1.5-1.5 1.5h-9C2.67 13 2 12.33 2 11.5v-7Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M6 10.5V7m0 2c1.2 0 2.2-.4 3.2-1.4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><circle cx="6" cy="6.8" r="1" fill="currentColor"/><circle cx="9.8" cy="7.4" r="1" fill="currentColor"/></svg>';
  const GIT_BRANCH_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M5 5.5v5m6-4.5v1a2 2 0 0 1-2 2H5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/><circle cx="5" cy="4" r="1.5" stroke="currentColor" stroke-width="1.4"/><circle cx="5" cy="12" r="1.5" stroke="currentColor" stroke-width="1.4"/><circle cx="11" cy="4.5" r="1.5" stroke="currentColor" stroke-width="1.4"/></svg>';
  const GIT_CHEVRON_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4.5 6.25 8 9.75l3.5-3.5" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const GIT_SEARCH_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="7.25" cy="7.25" r="4.75" stroke="currentColor" stroke-width="1.4"/><path d="M10.8 10.8 13.75 13.75" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
  const GIT_CHECK_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.5 8.5 6.5 11.5 12.75 4.75" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  let gitWorkspace = null;
  let gitWorkspaceKey = '';
  let gitWorkspaceFetchedAt = 0;
  let gitFetchInflight = false;
  let gitBarCard = null;
  let gitBarRoot = null;
  let gitBarSig = '';
  let gitPopover = null;
  let gitPopoverTrigger = null;
  let gitPopoverMode = '';
  let gitBranches = null;
  let gitBranchesRepo = '';
  let gitBranchesLoading = false;
  let gitPopoverError = '';
  let gitSwitching = '';

  function gitRpc(method, extra = {}, timeoutMs = 20000) {
    const config = window.__AG_FOREST_FILE_BRIDGE__;
    if (!config?.port || !config?.token) return Promise.reject(new Error(copy().bridgeUnavailable));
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
        if (!response.ok || payload?.ok === false) throw new Error(payload?.error || `HTTP ${response.status}`);
        return payload;
      })
      .finally(() => {
        clearTimeout(timer);
      });
  }

  function findComposerCard() {
    for (const card of document.querySelectorAll('.surface-composer-card')) {
      if (!card.isConnected) continue;
      if (card.closest('[role="dialog"], [data-testid="side-question-tab-conversation"], [data-testid="agy-inline-edit-host"], [data-ag-pt-inline-edit-host]')) continue;
      return card;
    }
    return null;
  }

  function gitBranchDisplay(git) {
    if (!git || typeof git !== 'object') return '';
    if (git.detached) return git.headSha ? `detached @${git.headSha}` : 'detached';
    return git.branch || git.recordedBranch || '';
  }

  function maybeFetchGitContext() {
    if (!prefs.gitBar) return;
    const info = bridge.getWorkspaceInfo?.() || null;
    const uris = info?.workspaceUris || [];
    const key = uris.join('|');
    const now = Date.now();
    if (key !== gitWorkspaceKey) {
      gitWorkspaceKey = key;
      gitWorkspace = null;
      gitWorkspaceFetchedAt = 0;
      gitBranches = null;
    }
    if (!uris.length) {
      gitWorkspace = null;
      return;
    }
    if (gitFetchInflight) return;
    if (gitWorkspace && now - gitWorkspaceFetchedAt < GIT_CONTEXT_TTL_MS) return;
    gitFetchInflight = true;
    gitRpc('git.context', { workspaceUris: uris })
      .then((res) => {
        gitWorkspace = res?.workspace || null;
        gitWorkspaceFetchedAt = Date.now();
        gitBarSig = '';
      })
      .catch(() => {
        gitWorkspace = null;
      })
      .finally(() => {
        gitFetchInflight = false;
        if (!disposed) enhance();
      });
  }

  function ensureGitBar() {
    if (!prefs.gitBar || !window.__AG_FOREST_FILE_BRIDGE__?.port) {
      cleanupGitBar();
      return;
    }
    maybeFetchGitContext();
    const card = findComposerCard();
    if (!card || !gitWorkspace?.git) {
      cleanupGitBar();
      return;
    }
    // 新版 App 的选择器行（本机/工作区/分支）在新对话布局里整体移进 input-box-bottom-toolbar
    // 且挪到输入框上方，而且整行是 .surface-composer-card 的兄弟节点（不在 card 内）。
    // 所以按文档级查触发器：出现任一可见的原生 location/project/branch 触发器（排除
    // 对话框/内联编辑/注入行）即判定重复。会话视图实测不渲染这些触发器，gitBar 独占不受影响。
    const hasNativeRow = [...document.querySelectorAll(
      '[data-testid="location-selector-trigger"],[data-testid="project-selector-trigger"],[data-testid="branch-pill-trigger"]'
    )].some((tr) => tr.getClientRects().length
      && !tr.closest('[role="dialog"], [data-testid="side-question-tab-conversation"], [data-testid="agy-inline-edit-host"], [data-ag-pt-inline-edit-host], [data-ag-pt-git-root]'));
    if (hasNativeRow) {
      cleanupGitBar();
      return;
    }
    const sig = `${gitWorkspace.gitSig || ''}|${gitBranchDisplay(gitWorkspace.git)}`;
    if (gitBarRoot?.isConnected && gitBarCard === card && gitBarSig === sig) return;
    renderGitBar(card, sig);
  }

  function gitTagRow(pill, git, folders) {
    const wsLabel = git.isWorktree ? git.worktreeName || git.folderName || git.repoName : git.folderName || git.repoName;
    const extraFolders = Math.max(0, folders.length - 1);
    const ws = document.createElement('button');
    ws.type = 'button';
    ws.className = `ag-pt-git-item ag-pt-git-ws${git.missing ? '' : ' ag-pt-git-item-btn'}`;
    ws.setAttribute('data-ag-pt-git-folder', '1');
    if (!wsLabel) return null;
    ws.innerHTML =
      `<span class="ag-pt-git-icon">${git.isWorktree ? GIT_WORKTREE_SVG : GIT_FOLDER_SVG}</span>` +
      `<span class="ag-pt-git-name">${escapeHtml(wsLabel)}</span>` +
      (git.isWorktree ? `<span class="ag-pt-git-tag">${escapeHtml(copy().gitWorktree)}</span>` : '') +
      (git.missing ? `<span class="ag-pt-git-tag" data-tone="error">${escapeHtml(copy().gitDeleted)}</span>` : '') +
      (extraFolders > 0 ? `<span class="ag-pt-git-tag">+${extraFolders}</span>` : '');
    ws.title = git.path ? (git.missing ? git.path : `${git.path}\n${copy().gitClickOpen}`) : '';
    ws.disabled = Boolean(git.missing);
    ws.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (git.missing) return;
      if (extraFolders > 0) openGitPopover('folders');
      else void gitRpc('git.openFolder', { path: git.path }).catch(() => {});
    });
    pill.appendChild(ws);
    return ws;
  }

  function renderGitBar(card, sig) {
    const t = copy();
    const git = gitWorkspace.git;
    const folders = Array.isArray(gitWorkspace.folders) ? gitWorkspace.folders : [];
    if (gitBarRoot?.isConnected && gitBarRoot.parentElement !== card) gitBarRoot.remove();
    if (!gitBarRoot || !gitBarRoot.isConnected) {
      gitBarRoot = document.createElement('div');
      gitBarRoot.className = 'ag-pt-git-root';
      gitBarRoot.setAttribute('data-ag-pt-git-root', '1');
      gitBarRoot.setAttribute('data-ag-plugin-ui', '1');
      gitBarRoot.setAttribute('data-ag-no-i18n', '1');
    }
    gitBarRoot.innerHTML = '';
    const pill = document.createElement('div');
    pill.className = 'ag-pt-git-pill';
    pill.setAttribute('data-ag-pt-git-pill', '1');
    const env = document.createElement('span');
    env.className = 'ag-pt-git-item ag-pt-git-env';
    env.innerHTML = `<span class="ag-pt-git-icon">${GIT_MONITOR_SVG}</span><span class="ag-pt-git-name">${escapeHtml(t.gitLocal)}</span>`;
    pill.appendChild(env);
    gitTagRow(pill, git, folders);
    const branchLabel = gitBranchDisplay(git);
    if (branchLabel) {
      const trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.className = 'ag-pt-git-trigger';
      trigger.setAttribute('data-ag-pt-git-trigger', '1');
      trigger.setAttribute('aria-label', t.gitPopoverAria);
      trigger.innerHTML =
        `<span class="ag-pt-git-icon">${GIT_BRANCH_SVG}</span>` +
        `<span class="ag-pt-git-branch">${escapeHtml(branchLabel)}</span>` +
        (git.operation ? `<span class="ag-pt-git-tag" data-tone="warn">${escapeHtml(git.operation)}</span>` : '') +
        `<span class="ag-pt-git-chev">${GIT_CHEVRON_SVG}</span>`;
      trigger.title = branchLabel;
      trigger.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        toggleGitPopover('branches', trigger);
      });
      pill.appendChild(trigger);
    }
    gitBarRoot.appendChild(pill);
    // 与原生一致：整行位于 .surface-composer-card 外部（行在上、卡片在下），
    // 插进卡片内部会让行区落在卡片白色底上，与原生行坐在页面底色上不一致
    if (gitBarRoot.parentElement !== card.parentElement) card.parentElement.insertBefore(gitBarRoot, card);
    gitBarCard = card;
    gitBarSig = sig;
  }

  function toggleGitPopover(mode, trigger) {
    if (gitPopover && gitPopoverMode === mode) {
      closeGitPopover();
      return;
    }
    openGitPopover(mode, trigger);
  }

  function closeGitPopover() {
    gitPopover?.remove();
    gitPopover = null;
    gitPopoverTrigger = null;
    gitPopoverMode = '';
    document.removeEventListener('pointerdown', onGitPopoverOutside, true);
    document.removeEventListener('scroll', onGitPopoverScroll, true);
  }

  function onGitPopoverOutside(event) {
    if (!gitPopover) return;
    if (gitPopover.contains(event.target) || gitPopoverTrigger?.contains(event.target)) return;
    closeGitPopover();
  }

  function onGitPopoverScroll() {
    closeGitPopover();
  }

  function openGitPopover(mode, trigger) {
    closeGitPopover();
    const t = copy();
    gitPopoverMode = mode;
    gitPopoverTrigger = trigger || null;
    gitPopoverError = '';
    gitPopover = document.createElement('div');
    gitPopover.className = 'ag-pt-git-pop agy-overlay surface-glass bg-card text-foreground';
    gitPopover.setAttribute('data-ag-pt-git-popover', '1');
    gitPopover.setAttribute('role', 'dialog');
    gitPopover.setAttribute('aria-label', mode === 'folders' ? t.gitFolders : t.gitPopoverAria);
    gitPopover.setAttribute('data-ag-plugin-ui', '1');
    gitPopover.setAttribute('data-ag-no-i18n', '1');
    const rect = trigger?.getBoundingClientRect?.();
    if (rect) {
      gitPopover.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - 352))}px`;
      gitPopover.style.bottom = `${Math.max(8, window.innerHeight - rect.top + 6)}px`;
    }
    if (mode === 'branches') {
      const search = document.createElement('div');
      search.className = 'ag-pt-git-pop-search';
      search.innerHTML = `<span class="ag-pt-git-icon">${GIT_SEARCH_SVG}</span>`;
      const input = document.createElement('input');
      input.type = 'text';
      // 宿主 :focus-visible 描边用 !important 覆盖皮肤样式，借其 .no-focus-ring 豁免类关闭
      input.classList.add('no-focus-ring');
      input.placeholder = t.gitSearchBranches;
      input.setAttribute('aria-label', t.gitSearchBranches);
      input.addEventListener('input', () => {
        renderGitBranchList(input.value);
      });
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          closeGitPopover();
        }
      });
      search.appendChild(input);
      gitPopover.appendChild(search);
      const body = document.createElement('div');
      body.className = 'ag-pt-git-pop-body';
      body.setAttribute('role', 'listbox');
      body.setAttribute('aria-label', t.gitPopoverAria);
      body.setAttribute('data-ag-pt-git-branch-list', '1');
      gitPopover.appendChild(body);
      void loadGitBranches();
      setTimeout(() => input.focus(), 20);
    } else {
      const body = document.createElement('div');
      body.className = 'ag-pt-git-pop-body';
      body.setAttribute('data-ag-pt-git-folder-list', '1');
      gitPopover.appendChild(body);
      renderGitFolderList(body);
    }
    document.body.appendChild(gitPopover);
    document.addEventListener('pointerdown', onGitPopoverOutside, true);
    document.addEventListener('scroll', onGitPopoverScroll, true);
  }

  function renderGitFolderList(body) {
    body.innerHTML = '';
    const folders = Array.isArray(gitWorkspace?.folders) ? gitWorkspace.folders : [];
    for (const folder of folders) {
      const fg = folder?.git || {};
      const fPath = folder?.path || fg.path || '';
      const fBranch = gitBranchDisplay(fg);
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'ag-pt-git-branch-row';
      row.disabled = Boolean(fg.missing || !fPath);
      row.innerHTML =
        `<span class="ag-pt-git-branch-ico">${fg.isWorktree ? GIT_WORKTREE_SVG : GIT_FOLDER_SVG}</span>` +
        `<span class="ag-pt-git-branch-main"><span class="ag-pt-git-branch-title">${escapeHtml(folder?.name || fg.folderName || '')}</span>` +
        (fPath ? `<span class="ag-pt-git-branch-sub">${escapeHtml(fBranch ? `${fBranch} - ${fPath}` : fPath)}</span>` : '') +
        '</span>';
      row.addEventListener('click', () => {
        closeGitPopover();
        void gitRpc('git.openFolder', { path: fPath }).catch(() => {});
      });
      body.appendChild(row);
    }
  }

  async function loadGitBranches() {
    const git = gitWorkspace?.git;
    if (!git?.path) {
      gitBranches = [];
      gitPopoverError = copy().gitLoadFailed;
      renderGitBranchList('');
      return;
    }
    gitBranchesLoading = true;
    gitPopoverError = '';
    renderGitBranchList('');
    try {
      const res = await gitRpc('git.branches', { workspacePath: git.path });
      if (res?.ok && Array.isArray(res.branches)) {
        gitBranches = res.branches;
        gitBranchesRepo = res.repoName || res.folderName || git.repoName || git.folderName || '';
        if (res.git) {
          gitWorkspace = { ...gitWorkspace, git: res.git };
          gitBarSig = '';
        }
      } else {
        gitBranches = [];
        gitPopoverError = res?.error || copy().gitLoadFailed;
      }
    } catch (e) {
      gitBranches = [];
      gitPopoverError = e?.message || copy().gitLoadFailed;
    } finally {
      gitBranchesLoading = false;
      renderGitBranchList(currentGitQuery());
    }
  }

  function currentGitQuery() {
    return gitPopover?.querySelector('input')?.value || '';
  }

  function formatGitSwitchError(res) {
    const t = copy();
    if (res?.code === 'CHECKOUT_CONFLICT') {
      return res.error ? `${t.gitConflict}: ${res.error}` : t.gitConflict;
    }
    if (res?.code === 'OPERATION_IN_PROGRESS') return t.gitOpInProgress;
    if (res?.code === 'CHECKED_OUT_IN_WORKTREE') return `${t.gitCheckedOut} ${res.checkedOutPath || ''}`.trim();
    return res?.error || t.gitSwitchFailed;
  }

  async function switchGitBranch(name) {
    const git = gitWorkspace?.git;
    if (!git?.path || gitSwitching) return;
    const item = (gitBranches || []).find((b) => b.name === name);
    if (item?.current) {
      closeGitPopover();
      return;
    }
    gitSwitching = name;
    gitPopoverError = '';
    renderGitBranchList(currentGitQuery());
    try {
      const res = await gitRpc('git.switch', { workspacePath: git.path, branch: name });
      if (res?.ok) {
        if (res.workspace) {
          gitWorkspace = res.workspace;
          gitWorkspaceFetchedAt = Date.now();
          gitBarSig = '';
        }
        closeGitPopover();
        enhance();
      } else {
        gitPopoverError = formatGitSwitchError(res);
        gitSwitching = '';
        renderGitBranchList(currentGitQuery());
        void loadGitBranches();
      }
    } catch (e) {
      gitPopoverError = e?.message || copy().gitSwitchFailed;
      gitSwitching = '';
      renderGitBranchList(currentGitQuery());
    } finally {
      if (gitSwitching === name) gitSwitching = '';
    }
  }

  function renderGitBranchList(query) {
    const body = gitPopover?.querySelector('[data-ag-pt-git-branch-list]');
    if (!body) return;
    const t = copy();
    const git = gitWorkspace?.git;
    const q = String(query || '').trim().toLowerCase();
    const list = Array.isArray(gitBranches) ? gitBranches : [];
    const filtered = q
      ? list.filter((b) => b.name.toLowerCase().includes(q) || (b.checkedOutPath && b.checkedOutPath.toLowerCase().includes(q)))
      : list;
    body.innerHTML = '';
    if (gitBranchesRepo) {
      const repo = document.createElement('div');
      repo.className = 'ag-pt-git-pop-repo';
      repo.innerHTML = `<span class="ag-pt-git-icon">${GIT_FOLDER_SVG}</span><span class="ag-pt-git-pop-repo-name">${escapeHtml(gitBranchesRepo)}</span>`;
      repo.title = git?.path || gitBranchesRepo;
      body.appendChild(repo);
    }
    const activeOp = git?.operation || '';
    if (activeOp) {
      const notice = document.createElement('div');
      notice.className = 'ag-pt-git-pop-notice';
      notice.textContent = `${t.gitOpInProgress} (${activeOp})`;
      body.appendChild(notice);
    }
    if (gitPopoverError) {
      const notice = document.createElement('div');
      notice.className = 'ag-pt-git-pop-notice';
      notice.setAttribute('data-tone', 'error');
      notice.setAttribute('role', 'alert');
      notice.textContent = gitPopoverError;
      body.appendChild(notice);
    }
    if (gitBranchesLoading && !gitBranches) {
      const empty = document.createElement('div');
      empty.className = 'ag-pt-git-pop-empty';
      empty.textContent = t.gitLoading;
      body.appendChild(empty);
      return;
    }
    if (!gitBranchesLoading && !filtered.length) {
      const empty = document.createElement('div');
      empty.className = 'ag-pt-git-pop-empty';
      empty.textContent = t.gitNoMatch;
      body.appendChild(empty);
      return;
    }
    for (const item of filtered) {
      const occupied = Boolean(item.checkedOutPath);
      const busy = gitSwitching === item.name;
      const row = document.createElement('button');
      row.type = 'button';
      row.className = `ag-pt-git-branch-row${occupied ? ' is-occupied' : ''}`;
      row.setAttribute('data-current', item.current ? 'true' : 'false');
      row.setAttribute('aria-selected', item.current ? 'true' : 'false');
      row.disabled = occupied || Boolean(gitSwitching) || Boolean(activeOp && !item.current);
      row.innerHTML =
        `<span class="ag-pt-git-branch-ico">${GIT_BRANCH_SVG}</span>` +
        `<span class="ag-pt-git-branch-main"><span class="ag-pt-git-branch-title">${escapeHtml(item.name)}</span>` +
        (occupied ? `<span class="ag-pt-git-branch-sub">${escapeHtml(`${t.gitCheckedOut} ${item.checkedOutPath}`)}</span>` : '') +
        '</span>' +
        (busy ? `<span class="ag-pt-git-branch-right ag-pt-git-branch-busy">${escapeHtml(t.gitSwitching)}</span>` : item.current ? `<span class="ag-pt-git-branch-right">${GIT_CHECK_SVG}</span>` : '');
      row.title = item.name;
      row.addEventListener('click', () => {
        void switchGitBranch(item.name);
      });
      body.appendChild(row);
    }
  }

  function cleanupGitBar() {
    closeGitPopover();
    gitBarRoot?.remove();
    gitBarRoot = null;
    gitBarCard = null;
    gitBarSig = '';
    gitBranches = null;
  }

  function setPrefs(patch) {
    prefs = normalizePrefs({ ...prefs, ...patch });
    savePrefs();
    applyPreferences();
  }

  function applyPreferences() {
    if (disposed) return;
    if (prefs.branch) {
      ensureResponseBranchActions();
      ensureMenus();
    } else {
      cleanupBranchUi();
    }
    if (prefs.edit) {
      ensureEditButtons();
      tryResumeSuspendedEdit();
    } else {
      cancelEdit();
      suspendedEdits.clear();
      cleanupEditUi();
    }
    if (prefs.gitBar) ensureGitBar();
    else cleanupGitBar();
    ensureSettingsRows();
  }

  function pickTerminalFromValue(value, xterm, depth, seen) {
    if (!value || (typeof value !== 'object' && typeof value !== 'function')) return null;
    if (depth > 4 || seen.has(value)) return null;
    seen.add(value);
    if (value.options && value.element === xterm && typeof value.refresh === 'function') return value;
    if (typeof value.nodeType === 'number') return null;
    let keys;
    try {
      keys = Object.keys(value);
    } catch (e) {
      return null;
    }
    for (let index = 0; index < keys.length && index < 80; index++) {
      let child;
      try {
        child = value[keys[index]];
      } catch (e) {
        continue;
      }
      const found = pickTerminalFromValue(child, xterm, depth + 1, seen);
      if (found) return found;
    }
    return null;
  }

  // xterm 走 DOM renderer 时行内样式由实例 options 生成，只改 CSS 不影响文字，必须从 React Fiber 找到实例
  function applyTerminalFont(xterm) {
    if (!xterm || xterm.getAttribute?.('data-ag-terminal-font') === '1') return;
    let fiber = null;
    try {
      const host = xterm.parentElement;
      const key = host && Object.keys(host).find((name) => name.startsWith('__reactFiber$'));
      fiber = key ? host[key] : null;
    } catch (e) {
      fiber = null;
    }
    for (let depth = 0; fiber && depth < 12; depth++, fiber = fiber.return) {
      let hook = fiber.memoizedState;
      for (let guard = 0; hook && guard < 40; guard++, hook = hook.next) {
        const terminal = pickTerminalFromValue(hook.memoizedState, xterm, 0, new WeakSet());
        if (!terminal) continue;
        try {
          terminal.options.fontFamily = TERMINAL_FONT_FAMILY;
          terminal.options.fontSize = TERMINAL_FONT_SIZE;
          terminal.refresh?.(0, Math.max(0, (terminal.rows || 1) - 1));
        } catch (e) {}
        xterm.setAttribute('data-ag-terminal-font', '1');
        return;
      }
    }
  }

  function ensureTerminalFont() {
    for (const xterm of document.querySelectorAll('.xterm')) applyTerminalFont(xterm);
  }

  function enhance() {
    if (disposed) return;
    retryComposerRecoveries();
    reconcilePendingEdit();
    applyPreferences();
    ensureScrollToUserButtons();
    ensureTerminalFont();
    ensureUserCard();
    maybeSyncAccounts();
  }

  function scheduleEnhance() {
    if (disposed || enhanceTimer) return;
    enhanceTimer = setTimeout(() => {
      enhanceTimer = null;
      enhance();
    }, ENHANCE_DELAY_MS);
  }

  function checkRoute() {
    if (disposed) return;
    if (location.pathname !== lastRoute) {
      lastRoute = location.pathname;
      if (pendingEdit) suspendEdit({ restoreDraft: false });
      scheduleEnhance();
    }
  }

  function handleStorage(event) {
    if (disposed || event?.key !== PREFS_STORAGE_KEY) return;
    prefs = readPrefs();
    applyPreferences();
  }

  function cleanupSettings() {
    for (const node of document.querySelectorAll('[data-ag-pt-setting-row]')) node.remove();
    closeSelectMenu();
    externalSettings.clear();
  }

  function teardownPowerTools() {
    if (disposed) return;
    cancelEdit();
    disposed = true;
    suspendedEdits.clear();
    composerRecoveries.clear();
    editSubmissions.clear();
    branching.clear();
    if (enhanceTimer) clearTimeout(enhanceTimer);
    if (routeTimer) clearInterval(routeTimer);
    if (toastTimer) clearTimeout(toastTimer);
    enhanceTimer = routeTimer = toastTimer = null;
    observer?.disconnect?.();
    observer = null;
    window.removeEventListener?.('storage', handleStorage);
    cleanupBranchUi();
    cleanupEditUi();
    cleanupSettings();
    cleanupUserCard();
    cleanupAccounts();
    cleanupGitBar();
    for (const node of document.querySelectorAll('[data-ag-pt-scroll-user]')) node.remove();
    try {
      tooltipRegistration?.();
    } catch (e) {}
    tooltipRegistration = null;
    tooltipRegistrar = null;
    tooltipLabel = '';
    document.getElementById('ag-pt-toast')?.remove();
    try {
      delete window.__agForestPowerToolsNotify;
      delete window.__agForestPowerToolsRegisterSetting;
      delete window.__agForestPowerToolsTeardown;
      delete window.__agForestPowerToolsSync;
      delete window.__agForestPowerToolsSetPrefs;
      delete window.__agForestPowerTools;
    } catch (e) {
      window.__agForestPowerToolsTeardown = null;
      window.__agForestPowerToolsSync = null;
      window.__agForestPowerToolsSetPrefs = null;
      window.__agForestPowerToolsNotify = null;
      window.__agForestPowerToolsRegisterSetting = null;
      window.__agForestPowerTools = null;
    }
  }

  window.__agForestPowerToolsTeardown = teardownPowerTools;
  window.__agForestPowerToolsRegisterSetting = registerSetting;
  window.__agForestPowerToolsSync = () => {
    if (!disposed) enhance();
  };
  window.__agForestPowerToolsSetPrefs = setPrefs;
  window.__agForestPowerTools = {
    get: () => ({
      ...prefs,
      pendingEdit: pendingEdit
        ? {
            cascadeId: pendingEdit.cascadeId,
            stepIndex: pendingEdit.stepIndex,
            submitting: Boolean(pendingEdit.submitting)
          }
        : null,
      suspendedEdits: suspendedEdits.size,
      composerRecoveries: composerRecoveries.size,
      responseActions: document.querySelectorAll('[data-ag-pt-response-actions]').length,
      scrollToUserButtons: document.querySelectorAll('[data-ag-pt-scroll-user]').length,
      editButtons: document.querySelectorAll('[data-ag-pt-edit-button]').length
    }),
    set: setPrefs,
    sync: () => window.__agForestPowerToolsSync?.(),
    branch: (conversationId = currentConversationId(), stepIndex = -1) =>
      runBranch(conversationId, stepIndex),
    beginEdit: (element) => beginEdit(element),
    cancelEdit,
    submitEdit,
    teardown: teardownPowerTools
  };

  if (ctx && ctx.__agForestPowerToolsExposeForTest) {
    ctx.__agForestPowerToolsExports = {
      normalizePrefs,
      readPrefs,
      savePrefs,
      setPrefs,
      syncSettingsRows,
      copy,
      maxResponseStepIndex,
      hasOpenPopup,
      isVisiblePopup,
      applyTerminalFont,
      ensureTerminalFont,
      TERMINAL_FONT_FAMILY,
      TERMINAL_FONT_SIZE,
      teardownPowerTools,
      getPrefs: () => ({ ...prefs })
    };
  }

  window.addEventListener?.('storage', handleStorage);
  routeTimer = setInterval(checkRoute, ROUTE_CHECK_MS);

  if (typeof MutationObserver === 'function') {
    observer = new MutationObserver(scheduleEnhance);
    observer.observe(document.documentElement || document.body, {
      childList: true,
      subtree: true
    });
  }

  if (typeof ctx?.onCleanup === 'function') ctx.onCleanup(teardownPowerTools);

  if (document.body) {
    enhance();
  } else {
    document.addEventListener('DOMContentLoaded', enhance, { once: true });
  }
})(typeof ctx !== 'undefined' ? ctx : undefined);
