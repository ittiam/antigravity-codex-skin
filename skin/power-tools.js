/**
 * 幽林深色 · 会话分支与原位编辑
 *
 * Conversation fork and in-place edit behavior adapted from WhiteBr1ck/agy-powertools
 * (MIT License). This module owns only the DOM adapters and edit lifecycle; host
 * service discovery and minified-symbol resolution live in native-bridge.js.
 */
(function (ctx) {
  'use strict';

  try {
    if (typeof window.__agForestPowerToolsTeardown === 'function') {
      window.__agForestPowerToolsTeardown();
    }
  } catch (e) {}

  const PREFS_STORAGE_KEY = 'ag-forest-powertools-prefs';
  const DEFAULT_PREFS = { branch: true, edit: true };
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
          editSettingDesc: '直接在被编辑的用户消息下方修改并重新发送'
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
          editSettingDesc: 'Edit a user message directly below it and resend'
        };
  }

  function normalizePrefs(value) {
    const source = value && typeof value === 'object' ? value : {};
    return {
      branch: source.branch === undefined ? DEFAULT_PREFS.branch : Boolean(source.branch),
      edit: source.edit === undefined ? DEFAULT_PREFS.edit : Boolean(source.edit)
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
    for (const [key, spec] of externalSettings) {
      let row = card.querySelector(`[data-ag-pt-setting-row="${key}"]`);
      if (!row) {
        row = buildSettingRow(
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
    // 设置面板的 DOM 变动会频繁触发 enhance；同值 setAttribute 仍会让浏览器
    // 失效整棵样式树，弹窗打开时必须跳过没有变化的写入。
    for (const key of ['branch', 'edit']) {
      const toggle = document.querySelector(`[data-ag-pt-setting-switch="${key}"]`);
      const next = String(Boolean(prefs[key]));
      if (toggle && toggle.getAttribute('aria-checked') !== next) {
        toggle.setAttribute('aria-checked', next);
      }
    }
    for (const [key, spec] of externalSettings) {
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
