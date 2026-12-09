/**
 * 幽林深色 · 输入效率
 *
 * Composer paste/drop, sidebar folder drop and file actions adapted from
 * WhiteBr1ck/agy-powertools (MIT License). Filesystem work is delegated to the
 * daemon's token-guarded loopback bridge; everything else uses host services
 * resolved by native-bridge.js.
 */
(function (ctx) {
  'use strict';

  try {
    if (typeof window.__agForestInputToolsTeardown === 'function') {
      window.__agForestInputToolsTeardown();
    }
  } catch (e) {}

  const PREFS_STORAGE_KEY = 'ag-forest-input-prefs';
  const DEFAULT_PREFS = {
    paste: true,
    oversizedDrop: true,
    folderDrop: true,
    fileMenu: true,
    sshPaste: true,
    defaultOpenApp: 'default'
  };
  const PASTE_THRESHOLD = 2000;
  const PASTE_COLLAPSE_MAX_BYTES = 1024 * 1024;
  const PASTE_FILE_MAX_BYTES = 32 * 1024 * 1024;
  const PASTE_MAX_ATTACHMENTS = 5;
  const OVERSIZED_THRESHOLD_BYTES = 20 * 1024 * 1024;

  const PASTE_ROOT_SELECTOR =
    '.surface-composer-card, [data-testid="agent-input-box"], [data-testid="agy-inline-edit-host"], [data-testid="ag-pt-inline-edit-host"], [aria-label="Message input"], [data-agy-original-aria-label="Message input"]';
  const PASTE_EXCLUDED_SELECTOR =
    '[data-ag-it-file-menu], [data-ag-it-file-menu-sub], .xterm, .monaco-editor, .monaco-diff-editor, [data-agy-management-page], [data-testid="comment-box"], input, textarea';
  const COMPOSER_DIRECT_SELECTOR =
    '[data-testid="agent-input-box"], [aria-label="Message input"], [data-agy-original-aria-label="Message input"], [data-testid="agy-inline-edit-host"], [data-testid="ag-pt-inline-edit-host"]';
  const COMPOSER_VIEW_SELECTOR = '[data-testid="conversation-view"]';
  const COMPOSER_EXCLUDED_SELECTOR =
    '.xterm, .monaco-editor, .monaco-diff-editor, [data-testid="overview-panel-host"], [role="tree"], [role="treeitem"], [data-ag-it-file-menu], [data-ag-it-file-menu-sub]';
  const COMPOSER_DIALOG_SELECTOR = '[role="dialog"], [aria-modal="true"]';
  const SIDEBAR_SELECTOR =
    '[data-testid="conversation-list-sidebar"], [data-testid="sidebar-navigation-items"], [data-testid="agy-management-trigger"], aside, .bg-sidebar';

  const bridge = window.__agForestNativeBridge;
  if (!bridge) return;

  let prefs = readPrefs();
  let disposed = false;
  let internalDragActive = false;
  let bypassingSyntheticEvent = false;
  let sidebarOverlay = null;
  let activeSidebar = null;
  let droppingFolder = false;
  let cancelHighlight = null;
  let fileMenu = null;
  let fileMenuSub = null;
  let fileMenuAbort = null;
  let fileMenuApps = null;
  let fileMenuAppsPromise = null;
  let toastTimer = null;
  let settingsUnregister = [];
  let settingsRegistered = false;
  let fileSubmenuTimer = null;
  let treeOpenButton = null;
  let treeTargetEntry = null;
  let treeObserver = null;
  let viewerOpenHost = null;
  let hostX = -1;
  let hostY = -1;
  let viewerOpenDisabled = false;
  let ensureRuns = [];
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const signal = controller?.signal;

  function isZhLang() {
    try {
      const attr = String(document.documentElement?.getAttribute?.('data-ag-lang') || '').trim().toLowerCase();
      if (attr === 'en' || attr.startsWith('en-')) return false;
      if (attr.startsWith('zh')) return true;
    } catch (e) {}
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
    return isZhLang()
      ? {
          pasteSetting: '长文本粘贴转附件',
          pasteSettingDesc: '超过 2000 字时转为 pasted-N.txt 附件',
          oversizedSetting: '大文件转引用',
          oversizedSettingDesc: '超过 20 MB 的文件拖入或粘贴时插入原生引用',
          folderSetting: '侧边栏拖入文件夹',
          folderSettingDesc: '把文件夹拖到侧边栏时直接创建项目',
          fileMenuSetting: '文件右键菜单',
          fileMenuSettingDesc: '在文件链接上提供引用、打开方式和复制操作',
          sshSetting: 'SSH 命令粘贴',
          sshSettingDesc: '在 SSH 连接框粘贴完整 ssh 命令时只填入地址',
          pastedAttached: '长文本已转为附件',
          pastedFailed: '无法自动引用粘贴文本',
          manualSave: '原文仍在剪贴板，请保存为文件后手动引用。',
          sshFilled: '已填入 SSH 地址。若需要密码，请在点击连接后的原生弹窗输入。',
          sshFormat: '请粘贴 ssh -p 端口 用户@主机，或直接输入 SSH 地址。',
          dropProject: '松开以创建项目',
          createdProject: '已创建项目',
          createdProjects: '已创建 {count} 个项目',
          existingProject: '项目已存在，已为你定位',
          onlyFolders: '仅支持拖入文件夹创建项目',
          onlyFoldersDesc: '请从文件管理器拖入文件夹到侧边栏。',
          createFailed: '创建项目失败',
          largeInserted: '大文件已作为引用插入',
          largeInsertedMany: '已作为引用插入 {count} 个大文件',
          attachFailed: '引用到输入框失败',
          attach: '引用到输入框',
          openWith: '打开方式',
          reveal: '打开所在文件夹',
          copyFile: '复制文件',
          copyPath: '复制路径',
          copiedFile: '已复制文件',
          copiedPath: '已复制文件路径',
          openFailed: '打开文件失败',
          revealFailed: '打开文件夹失败',
          copyFailed: '复制失败',
          detecting: '正在探测本机应用…',
          noApps: '未检测到可用应用',
          bridgeUnavailable: '文件桥未就绪，请确认皮肤 daemon 正在运行',
          defaultApp: '默认应用',
          fileExplorer: '文件资源管理器',
          terminal: '终端',
          gitBash: 'Git Bash',
          wsl: 'WSL',
          defaultOpenSetting: '默认文件打开方式',
          defaultOpenSettingDesc: '“打开方式”和侧栏“打开”默认使用的应用',
          openButtonLabel: '打开',
          openButtonAria: '打开文件菜单',
          openNoTarget: '请先选中或悬停一个文件',
          saveAs: '另存为…',
          savedAs: '已另存为 {path}',
          saveAsFailed: '另存失败'
        }
      : {
          pasteSetting: 'Collapse long pastes',
          pasteSettingDesc: 'Attach text over 2,000 characters as pasted-N.txt',
          oversizedSetting: 'Large file references',
          oversizedSettingDesc: 'Insert a native reference when dropping or pasting files over 20 MB',
          folderSetting: 'Drop folders on sidebar',
          folderSettingDesc: 'Create a project when a folder is dropped on the sidebar',
          fileMenuSetting: 'File context menu',
          fileMenuSettingDesc: 'Attach, open with, reveal and copy file links',
          sshSetting: 'SSH command paste',
          sshSettingDesc: 'Keep only the destination when pasting a full ssh command',
          pastedAttached: 'Long text attached',
          pastedFailed: 'Could not attach pasted text',
          manualSave: 'The text is still on your clipboard. Save it as a file and attach it manually.',
          sshFilled: 'SSH address filled. Enter the password in the native prompt if requested.',
          sshFormat: 'Paste ssh -p PORT user@host, or enter an SSH address.',
          dropProject: 'Drop to create project',
          createdProject: 'Project created',
          createdProjects: 'Created {count} projects',
          existingProject: 'Project already exists; located it',
          onlyFolders: 'Drop a folder to create a project',
          onlyFoldersDesc: 'Drag a folder from your file manager onto the sidebar.',
          createFailed: 'Failed to create project',
          largeInserted: 'Large file inserted as reference',
          largeInsertedMany: 'Inserted {count} large file references',
          attachFailed: 'Failed to attach file',
          attach: 'Attach to chat',
          openWith: 'Open with',
          reveal: 'Open containing folder',
          copyFile: 'Copy file',
          copyPath: 'Copy path',
          copiedFile: 'File copied',
          copiedPath: 'File path copied',
          openFailed: 'Failed to open file',
          revealFailed: 'Failed to open folder',
          copyFailed: 'Copy failed',
          detecting: 'Detecting installed apps…',
          noApps: 'No local apps available',
          bridgeUnavailable: 'File bridge unavailable. Check that the skin daemon is running',
          defaultApp: 'Default app',
          fileExplorer: 'File Explorer',
          terminal: 'Terminal',
          gitBash: 'Git Bash',
          wsl: 'WSL',
          defaultOpenSetting: 'Default file open destination',
          defaultOpenSettingDesc: 'Default app used by “Open with” and the sidebar open button',
          openButtonLabel: 'Open',
          openButtonAria: 'Open file menu',
          openNoTarget: 'Select or hover a file first',
          saveAs: 'Save as…',
          savedAs: 'Saved as {path}',
          saveAsFailed: 'Failed to save'
        };
  }

  function normalizePrefs(value) {
    const source = value && typeof value === 'object' ? value : {};
    const result = {};
    for (const key of Object.keys(DEFAULT_PREFS)) {
      if (key === 'defaultOpenApp') continue;
      result[key] = source[key] === undefined ? DEFAULT_PREFS[key] : Boolean(source[key]);
    }
    // defaultOpenApp 是应用 id 字符串而非开关，缺失或非法时回退到系统默认应用
    result.defaultOpenApp =
      typeof source.defaultOpenApp === 'string' && source.defaultOpenApp
        ? source.defaultOpenApp
        : DEFAULT_PREFS.defaultOpenApp;
    return result;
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

  function notify(message, tone = 'error') {
    if (typeof window.__agForestPowerToolsNotify === 'function') {
      window.__agForestPowerToolsNotify(message, tone);
      return;
    }
    if (!document.body) return;
    let node = document.getElementById('ag-it-toast');
    if (!node) {
      node = document.createElement('div');
      node.id = 'ag-it-toast';
      node.setAttribute('role', 'status');
      node.setAttribute('data-ag-plugin-ui', '1');
      node.setAttribute('data-ag-no-i18n', '1');
      document.body.appendChild(node);
    }
    node.dataset.tone = tone;
    node.textContent = message;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastTimer = null;
      node?.remove?.();
    }, tone === 'error' ? 5200 : 2400);
  }

  function format(template, values) {
    return String(template).replace(/\{(\w+)\}/g, (_, key) => String(values?.[key] ?? ''));
  }

  // ------------------------------------------------------------ daemon bridge

  async function fileRpc(method, extra = {}, timeoutMs = 20000) {
    const config = window.__AG_FOREST_FILE_BRIDGE__;
    if (!config?.port || !config?.token) throw new Error(copy().bridgeUnavailable);
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const response = await fetch(`http://127.0.0.1:${config.port}/rpc`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-ag-forest-token': config.token
        },
        body: JSON.stringify({ method, ...extra }),
        signal: controller?.signal
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload?.ok === false) {
        throw new Error(payload?.error || `HTTP ${response.status}`);
      }
      return payload;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // ------------------------------------------------------------- paste collapse

  function fallbackInsertPastedText(editable, pasted, editor) {
    try {
      editor?.focus?.();
    } catch (e) {}
    try {
      editable?.focus?.();
    } catch (e) {}
    let inserted = false;
    if (typeof document.execCommand === 'function') {
      try {
        inserted = Boolean(document.execCommand('insertText', false, pasted));
      } catch (e) {
        inserted = false;
      }
    }
    if (!inserted && typeof editable?.dispatchEvent === 'function') {
      const view = document.defaultView || window;
      const InputEventCtor = view?.InputEvent || globalThis.InputEvent;
      let event = null;
      if (typeof InputEventCtor === 'function') {
        try {
          event = new InputEventCtor('beforeinput', {
            inputType: 'insertText',
            data: pasted,
            bubbles: true,
            cancelable: true
          });
        } catch (e) {
          event = null;
        }
      }
      if (!event) {
        event = {
          type: 'beforeinput',
          inputType: 'insertText',
          data: pasted,
          bubbles: true,
          cancelable: true
        };
      }
      try {
        editable.dispatchEvent(event);
      } catch (e) {}
    }
  }

  async function attachOversizedPaste(editable, blob) {
    const t = copy();
    if (!blob || blob.size > PASTE_FILE_MAX_BYTES || !bridge.canAttachMention(editable)) {
      notify(t.manualSave, 'warning');
      return;
    }
    const route = location.pathname;
    const cascadeId = bridge.getComposerCascadeId(editable);
    let file = null;
    let failure = '';
    try {
      const base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',', 2)[1] || '');
        reader.onerror = () => reject(reader.error || new Error('读取剪贴板失败'));
        reader.readAsDataURL(blob);
      });
      file = await fileRpc('file.savePastedText', { base64 }, 30000);
      if (
        !disposed &&
        prefs.paste &&
        editable.isConnected &&
        route === location.pathname &&
        cascadeId === bridge.getComposerCascadeId(editable)
      ) {
        await bridge.attachFileToComposer(file, editable);
        notify(t.pastedAttached, 'success');
        return;
      }
    } catch (error) {
      failure = String(error?.message || error);
    }
    if (file?.path) {
      notify(`${t.manualSave}\n${file.path}`, failure ? 'error' : 'warning');
    } else {
      notify(failure ? `${t.manualSave}\n${failure}` : t.manualSave, 'error');
    }
  }

  function onPaste(event) {
    if (disposed || !event || event.defaultPrevented) return;
    const clipboard = event.clipboardData;
    if (!clipboard) return;
    const hasFiles =
      Boolean(clipboard.files?.length) ||
      Array.from(clipboard.items || []).some((item) => item?.kind === 'file');
    if (hasFiles) {
      if (prefs.oversizedDrop) void handleComposerFileTransfer(event, 'paste', false);
      return;
    }
    if (!prefs.paste) return;
    const rawTarget = event.target;
    const target = rawTarget?.nodeType === 3 ? rawTarget.parentElement : rawTarget;
    if (!target || typeof target.closest !== 'function') return;
    if (target.closest(PASTE_EXCLUDED_SELECTOR)) return;
    const editable = target.closest('[contenteditable="true"]');
    if (!editable || !editable.closest(PASTE_ROOT_SELECTOR)) return;
    const pasted = typeof clipboard.getData === 'function' ? String(clipboard.getData('text/plain') || '') : '';
    if (!pasted || pasted.length < PASTE_THRESHOLD) return;
    const blob = typeof Blob === 'function' ? new Blob([pasted]) : null;
    const byteLength =
      blob?.size ??
      (typeof TextEncoder === 'function' ? new TextEncoder().encode(pasted).length : pasted.length);
    if (byteLength > PASTE_COLLAPSE_MAX_BYTES) {
      event.preventDefault?.();
      event.stopImmediatePropagation?.();
      void attachOversizedPaste(editable, blob);
      return;
    }
    const targetComposer = bridge.getComposer(editable);
    const box = targetComposer?.box;
    if (!box || typeof box.attachFiles !== 'function') return;
    if (!bridge.composerSupportsTextAttach(editable)) return;
    const existing = Array.isArray(box.getMediaAttachments?.()) ? box.getMediaAttachments() : [];
    if (existing.length >= PASTE_MAX_ATTACHMENTS) return;
    const taken = new Set(
      existing
        .map((item) => String(item?.description || item?.name || item?.fileName || '').trim().toLowerCase())
        .filter(Boolean)
    );
    let sequence = 1;
    while (taken.has(`pasted-${sequence}.txt`)) sequence++;
    const file = new File([pasted], `pasted-${sequence}.txt`, { type: 'text/plain' });
    event.preventDefault?.();
    event.stopImmediatePropagation?.();
    try {
      Promise.resolve(box.attachFiles([file])).catch(() => {
        fallbackInsertPastedText(editable, pasted, targetComposer?.editor);
      });
    } catch (e) {
      fallbackInsertPastedText(editable, pasted, targetComposer?.editor);
    }
  }

  // --------------------------------------------------------- oversized drop

  function pointInElement(element, event) {
    if (!element || !event || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return false;
    const rect = element.getBoundingClientRect?.();
    if (!rect || !(rect.width > 0) || !(rect.height > 0)) return false;
    return (
      event.clientX >= rect.left &&
      event.clientX <= (Number.isFinite(rect.right) ? rect.right : rect.left + rect.width) &&
      event.clientY >= rect.top &&
      event.clientY <= (Number.isFinite(rect.bottom) ? rect.bottom : rect.top + rect.height)
    );
  }

  function isExternalFileDrag(dataTransfer, internal = false) {
    if (!dataTransfer || internal) return false;
    const types = dataTransfer.types;
    if (types) {
      if (typeof types.contains === 'function' && types.contains('Files')) return true;
      try {
        if (Array.from(types).includes('Files')) return true;
      } catch (e) {}
    }
    return Boolean(dataTransfer.files?.length);
  }

  function findSidebarElement(target, event) {
    const direct =
      target?.closest?.(SIDEBAR_SELECTOR) ||
      target?.closest?.('.bg-sidebar');
    if (direct) return direct.closest?.('[data-testid="conversation-list-sidebar"], aside, .bg-sidebar') || direct;
    const sidebar = document.querySelector('[data-testid="conversation-list-sidebar"]');
    if (sidebar && pointInElement(sidebar, event)) return sidebar;
    return null;
  }

  function findComposerDropTarget(target, event) {
    if (findSidebarElement(target, event)) return null;
    const direct = target?.closest?.(COMPOSER_DIRECT_SELECTOR);
    if (direct) return direct;
    if (target?.closest?.(COMPOSER_EXCLUDED_SELECTOR)) return null;
    const dialog = target?.closest?.(COMPOSER_DIALOG_SELECTOR);
    if (dialog) return dialog.querySelector?.(COMPOSER_DIRECT_SELECTOR) || null;
    const view = target?.closest?.(COMPOSER_VIEW_SELECTOR);
    if (view) return view.querySelector?.(COMPOSER_DIRECT_SELECTOR) || view;
    const main = target?.closest?.('main');
    if (main) {
      const input = main.querySelector?.(COMPOSER_DIRECT_SELECTOR);
      if (input) return input;
    }
    for (const element of document.querySelectorAll?.(`${COMPOSER_DIRECT_SELECTOR}, ${COMPOSER_VIEW_SELECTOR}`) || []) {
      if (pointInElement(element, event)) return element.querySelector?.(COMPOSER_DIRECT_SELECTOR) || element;
    }
    return null;
  }

  function findComposerPasteTarget(rawTarget) {
    const target = rawTarget?.nodeType === 3 ? rawTarget.parentElement : rawTarget;
    if (!target || typeof target.closest !== 'function') return null;
    if (target.closest(PASTE_EXCLUDED_SELECTOR)) return null;
    const editable = target.closest('[contenteditable="true"]');
    return editable?.closest?.(PASTE_ROOT_SELECTOR) ? editable : null;
  }

  function isComposerMediaFile(file) {
    return (
      /^(?:image|audio|video)\//i.test(file?.type || '') ||
      /\.(?:avif|bmp|gif|heic|heif|ico|jpe?g|png|svg|tiff?|webp|aac|aif[fc]?|amr|flac|m4a|mp3|oga|ogg|opus|wav|wma|avi|m4v|mkv|mov|mp4|mpe?g|ogv|webm|wmv|3g[2p])$/i.test(
        file?.name || ''
      )
    );
  }

  function fileName(rawPath) {
    const clean = String(rawPath || '').replace(/[\\/]+$/, '');
    if (!clean) return '';
    const parts = clean.split(/[\\/]/).filter(Boolean);
    return parts.length ? parts[parts.length - 1] : '';
  }

  function partitionDroppedFiles(
    dataTransfer,
    {
      getPathForFile,
      maxBytes = OVERSIZED_THRESHOLD_BYTES,
      nativeHandlesNonMediaOversized = false
    } = {}
  ) {
    const oversizedRefs = [];
    const normalFiles = [];
    const unresolvedOversized = [];
    const passthroughFiles = [];
    if (!dataTransfer) return { oversizedRefs, normalFiles, unresolvedOversized, passthroughFiles };
    const threshold = Number.isFinite(Number(maxBytes)) && Number(maxBytes) > 0
      ? Number(maxBytes)
      : OVERSIZED_THRESHOLD_BYTES;
    const files = Array.from(dataTransfer.files || []);
    const items = Array.from(dataTransfer.items || []).filter((item) => !item?.kind || item.kind === 'file');
    const count = Math.max(files.length, items.length);
    const seen = new Set();

    for (let index = 0; index < count; index++) {
      const item = items[index] || null;
      let file = files[index] || null;
      if (!file && typeof item?.getAsFile === 'function') {
        try {
          file = item.getAsFile() || null;
        } catch (e) {}
      }
      if (!file) continue;
      let entry = null;
      if (typeof item?.webkitGetAsEntry === 'function') {
        try {
          entry = item.webkitGetAsEntry() || null;
        } catch (e) {}
      }
      const isDirectory = Boolean(entry?.isDirectory);
      const size = Number(file.size);
      if (
        isDirectory ||
        !Number.isFinite(size) ||
        size <= threshold ||
        (nativeHandlesNonMediaOversized && !isComposerMediaFile(file))
      ) {
        normalFiles.push(file);
        passthroughFiles.push(file);
        continue;
      }
      let rawPath = '';
      if (typeof getPathForFile === 'function') {
        try {
          rawPath = String(getPathForFile(file) || '');
        } catch (e) {}
      }
      if (!rawPath && typeof file.path === 'string') rawPath = file.path;
      rawPath = rawPath.trim();
      const uri = rawPath ? bridge.localPathToFileUri(rawPath) : '';
      if (!uri) {
        unresolvedOversized.push(file);
        passthroughFiles.push(file);
        continue;
      }
      if (seen.has(uri)) continue;
      seen.add(uri);
      oversizedRefs.push({
        file,
        path: rawPath,
        uri,
        name: String(file.name || fileName(rawPath) || '').trim(),
        size
      });
    }
    return { oversizedRefs, normalFiles, unresolvedOversized, passthroughFiles };
  }

  function dismissNativeOverlay(target) {
    if (!target || typeof target.dispatchEvent !== 'function') return;
    const view = document.defaultView || window;
    const DragEventCtor = view?.DragEvent || globalThis.DragEvent;
    const EventCtor = view?.Event || globalThis.Event;
    const DataTransferCtor = view?.DataTransfer || globalThis.DataTransfer;
    try {
      if (DragEventCtor) {
        const empty = DataTransferCtor ? new DataTransferCtor() : undefined;
        target.dispatchEvent(new DragEventCtor('dragleave', {
          bubbles: true,
          cancelable: true,
          relatedTarget: null,
          ...(empty ? { dataTransfer: empty } : {})
        }));
        target.dispatchEvent(new DragEventCtor('dragend', {
          bubbles: true,
          ...(empty ? { dataTransfer: empty } : {})
        }));
      } else if (EventCtor) {
        target.dispatchEvent(new EventCtor('dragleave', { bubbles: true, cancelable: true }));
        target.dispatchEvent(new EventCtor('dragend', { bubbles: true }));
      }
    } catch (e) {}
  }

  function forwardViaSyntheticEvent(type, target, files) {
    const isPaste = type === 'paste';
    const view = document.defaultView || window;
    const EventCtor = isPaste
      ? view?.ClipboardEvent || globalThis.ClipboardEvent
      : view?.DragEvent || globalThis.DragEvent;
    const DataTransferCtor = view?.DataTransfer || globalThis.DataTransfer;
    if (!target || !EventCtor || !DataTransferCtor || !files?.length) return false;
    try {
      const dataTransfer = new DataTransferCtor();
      for (const file of files) dataTransfer.items.add(file);
      target.dispatchEvent(
        new EventCtor(type, {
          bubbles: true,
          cancelable: true,
          ...(isPaste ? { clipboardData: dataTransfer } : { dataTransfer })
        })
      );
      return true;
    } catch (e) {
      return false;
    }
  }

  function runBypassing(fn) {
    bypassingSyntheticEvent = true;
    try {
      return fn();
    } finally {
      bypassingSyntheticEvent = false;
    }
  }

  // 合成事件之前确认目标仍是同一会话的同一个编辑器，避免流式结束时把文件
  // 重新投递到已经卸载或切走的输入框。
  function replayGuard(target) {
    const composer = bridge.getComposer(target);
    const editor = composer?.editor;
    const identity = () => bridge.getComposerCascadeId?.(target) || bridge.currentConversationId?.() || '';
    const cascadeId = identity();
    return () =>
      target?.isConnected !== false &&
      bridge.getComposer(target)?.editor === editor &&
      identity() === cascadeId;
  }

  function reportFileFailure(message) {
    if (disposed) return;
    const detail = String(message || '').trim();
    notify(detail ? `${copy().attachFailed}\n${detail}` : copy().attachFailed, 'error');
  }

  async function forwardFiles(files, target, eventTarget, type) {
    const canReplay = replayGuard(target);
    let replayed = false;
    try {
      if (!files?.length) return;
      const box = bridge.getComposer(target)?.box;
      if (box?.attachFiles) {
        const result = await box.attachFiles(files);
        if (result !== false && result?.ok !== false) return;
      }
      if (canReplay()) replayed = runBypassing(() => forwardViaSyntheticEvent(type, eventTarget, files));
      if (type === 'paste' && !replayed) {
        reportFileFailure(files.map((file) => file.name).filter(Boolean).join(', '));
      }
    } catch (error) {
      reportFileFailure(error?.message || error);
    } finally {
      if (type === 'drop' && !replayed && !disposed && canReplay()) {
        runBypassing(() => dismissNativeOverlay(eventTarget));
      }
    }
  }

  async function insertMentions(entries, target) {
    await Promise.all(
      entries.map((entry) =>
        bridge.attachFileToComposer(
          {
            mode: 'mention',
            kind: 'file',
            uri: entry.uri,
            path: entry.path,
            name: entry.name,
            size: entry.size,
            oversized: true
          },
          target
        )
      )
    );
    if (disposed) return;
    const names = entries.map((item) => item.name || item.path).filter(Boolean).join(', ');
    notify(
      entries.length === 1
        ? `${copy().largeInserted}\n${names}`
        : `${format(copy().largeInsertedMany, { count: entries.length })}\n${names}`,
      'success'
    );
  }

  async function handleComposerFileTransfer(event, type, internal = internalDragActive) {
    if (bypassingSyntheticEvent || disposed || !event || !prefs.oversizedDrop) return false;
    const isPaste = type === 'paste';
    if (!isPaste) internalDragActive = false;
    if (event.defaultPrevented) return false;
    if (!isPaste && !isExternalFileDrag(event.dataTransfer, internal)) return false;
    const transfer = isPaste ? event.clipboardData : event.dataTransfer;
    if (!transfer) return false;
    const target = isPaste ? findComposerPasteTarget(event.target) : findComposerDropTarget(event.target, event);
    if (!target) return false;
    const { oversizedRefs, passthroughFiles } = partitionDroppedFiles(transfer, {
      getPathForFile: (file) => globalThis.electronNative?.getPathForFile?.(file) || file?.path || '',
      maxBytes: OVERSIZED_THRESHOLD_BYTES,
      nativeHandlesNonMediaOversized: bridge.composerCanReadLocalPaths?.(target) === true
    });
    if (!oversizedRefs.length) return false;
    if (!bridge.canAttachMention(target)) return false;
    event.preventDefault?.();
    if (isPaste && event.stopImmediatePropagation) event.stopImmediatePropagation();
    else event.stopPropagation?.();
    const eventTarget = isPaste ? target : event.target || target;
    try {
      await Promise.all([
        forwardFiles(passthroughFiles, target, eventTarget, type),
        insertMentions(oversizedRefs, target)
      ]);
    } catch (error) {
      reportFileFailure(error?.message || error);
    }
    return true;
  }

  function onComposerDrop(event) {
    if (bypassingSyntheticEvent || disposed || !prefs.oversizedDrop) return;
    const wasInternal = internalDragActive;
    internalDragActive = false;
    void handleComposerFileTransfer(event, 'drop', wasInternal);
  }

  // ---------------------------------------------------------- sidebar folder drop

  function hideSidebarOverlay() {
    activeSidebar = null;
    sidebarOverlay?.remove?.();
    sidebarOverlay = null;
  }

  function showSidebarOverlay(sidebar) {
    activeSidebar = sidebar;
    const rect = sidebar.getBoundingClientRect?.();
    if (!rect || rect.width <= 0 || rect.height <= 0 || !document.body) return;
    if (!sidebarOverlay) {
      sidebarOverlay = document.createElement('div');
      sidebarOverlay.className = 'ag-it-sidebar-drop-overlay';
      sidebarOverlay.setAttribute('data-ag-it-sidebar-drop', '1');
      sidebarOverlay.setAttribute('data-ag-plugin-ui', '1');
      sidebarOverlay.setAttribute('data-ag-no-i18n', '1');
      const badge = document.createElement('div');
      badge.className = 'ag-it-sidebar-drop-badge';
      sidebarOverlay.appendChild(badge);
      document.body.appendChild(sidebarOverlay);
    }
    const badge = sidebarOverlay.firstElementChild;
    if (badge) badge.textContent = copy().dropProject;
    Object.assign(sidebarOverlay.style, {
      left: `${Math.round(rect.left)}px`,
      top: `${Math.round(rect.top)}px`,
      width: `${Math.round(rect.width)}px`,
      height: `${Math.round(rect.height)}px`
    });
  }

  function extractDroppedEntries(dataTransfer) {
    if (!dataTransfer) return [];
    const files = Array.from(dataTransfer.files || []);
    const items = Array.from(dataTransfer.items || []).filter((item) => !item?.kind || item.kind === 'file');
    const count = Math.max(files.length, items.length);
    const result = [];
    const seen = new Set();
    for (let index = 0; index < count; index++) {
      const item = items[index] || null;
      let file = files[index] || null;
      if (!file && typeof item?.getAsFile === 'function') {
        try {
          file = item.getAsFile() || null;
        } catch (e) {}
      }
      let rawPath = '';
      if (file && typeof globalThis.electronNative?.getPathForFile === 'function') {
        try {
          rawPath = String(globalThis.electronNative.getPathForFile(file) || '');
        } catch (e) {}
      }
      if (!rawPath && typeof file?.path === 'string') rawPath = file.path;
      const key = rawPath ? bridge.normalizeFolderUri(rawPath) || rawPath : '';
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      let entry = null;
      if (typeof item?.webkitGetAsEntry === 'function') {
        try {
          entry = item.webkitGetAsEntry() || null;
        } catch (e) {}
      }
      result.push({
        path: rawPath,
        name: String(file?.name || entry?.name || '').trim(),
        entryIsDir: entry ? Boolean(entry.isDirectory) : null,
        entryIsFile: entry ? Boolean(entry.isFile) : null
      });
    }
    return result;
  }

  function onSidebarDragOver(event) {
    if (disposed || !prefs.folderDrop || !isExternalFileDrag(event?.dataTransfer, internalDragActive)) {
      if (sidebarOverlay) hideSidebarOverlay();
      return;
    }
    const sidebar = findSidebarElement(event.target, event);
    if (!sidebar) {
      if (sidebarOverlay) hideSidebarOverlay();
      return;
    }
    event.preventDefault?.();
    event.stopPropagation?.();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    showSidebarOverlay(sidebar);
  }

  async function onSidebarDrop(event) {
    const wasInternal = internalDragActive;
    internalDragActive = false;
    hideSidebarOverlay();
    if (disposed || !prefs.folderDrop || !isExternalFileDrag(event?.dataTransfer, wasInternal)) return;
    const sidebar = findSidebarElement(event.target, event);
    if (!sidebar) return;
    event.preventDefault?.();
    event.stopPropagation?.();
    if (droppingFolder) return;
    const entries = extractDroppedEntries(event.dataTransfer);
    if (!entries.length) return;
    droppingFolder = true;
    try {
      const result = await bridge.createProjectsFromDroppedEntries(entries, { pin: false });
      if (disposed || !prefs.folderDrop) return;
      const created = Array.isArray(result?.created) ? result.created : [];
      const existing = Array.isArray(result?.existing) ? result.existing : [];
      const targets = [...created, ...existing];
      if (targets.length) {
        cancelHighlight?.();
        cancelHighlight = bridge.highlightProjects(targets, { primary: result?.target || targets[targets.length - 1] });
      }
      if (created.length === 1) {
        notify(`${copy().createdProject}\n${created[0].name}`, 'success');
      } else if (created.length > 1) {
        notify(
          `${format(copy().createdProjects, { count: created.length })}\n${created.map((item) => item.name).join(', ')}`,
          'success'
        );
      } else if (existing.length) {
        notify(`${copy().existingProject}\n${existing.map((item) => item.name).join(', ')}`, 'success');
      } else {
        notify(`${copy().onlyFolders}\n${copy().onlyFoldersDesc}`, 'warning');
      }
    } catch (error) {
      notify(`${copy().createFailed}\n${String(error?.message || error)}`, 'error');
    } finally {
      droppingFolder = false;
    }
  }

  function onSidebarDragLeave(event) {
    if (!activeSidebar) return;
    if (event.relatedTarget == null) {
      hideSidebarOverlay();
      return;
    }
    if (activeSidebar.contains?.(event.relatedTarget)) return;
    hideSidebarOverlay();
  }

  // --------------------------------------------------------------- SSH paste

  function sshCommandDestination(text) {
    const input = String(text || '').trimStart();
    if (!/^ssh(?:\.exe)?(?=\s|$)/i.test(input)) return null;
    const line = input.split(/[\r\n]/, 1)[0].trimEnd();
    const match =
      /^(?:ssh(?:\.exe)?)[ \t]+(?:-p[ \t]*([0-9]{1,5})[ \t]+)?(?:--[ \t]+)?((?:[A-Za-z0-9_][A-Za-z0-9._-]*@)*)([A-Za-z0-9_][A-Za-z0-9._-]*|\[[0-9A-Fa-f:.]+(?:%[A-Za-z0-9._-]+)?\])(?::([0-9]{1,5}))?(?=[ \t]|$)/i.exec(
        line
      );
    if (!match) return '';
    const optionPort = match[1];
    const user = match[2];
    const host = match[3];
    const destinationPort = match[4];
    const port = Number(optionPort ?? destinationPort);
    if ((optionPort && destinationPort) || ((optionPort || destinationPort) && !(port >= 1 && port <= 65535))) {
      return '';
    }
    return `${user}${host}${port ? `:${port}` : ''}`;
  }

  function onSshPaste(event) {
    if (disposed || !prefs.sshPaste) return;
    const input = event.target;
    if (!input?.matches?.('input[data-testid="ssh-connect-host-input"]') || input.readOnly || input.disabled) return;
    const dialog = input.closest('[data-testid="ssh-connect-dialog"]');
    if (!dialog) return;
    const destination = sshCommandDestination(event.clipboardData?.getData('text/plain') ?? '');
    if (destination === null) return;
    event.preventDefault();
    event.stopPropagation();
    if (destination) {
      const view = document.defaultView || window;
      Object.getOwnPropertyDescriptor(view.HTMLInputElement.prototype, 'value').set.call(input, destination);
      input.dispatchEvent(new view.Event('input', { bubbles: true }));
    }
    let status = dialog.querySelector('[data-ag-it-ssh-status]');
    if (!status) {
      status = document.createElement('p');
      status.className = 'ag-it-ssh-status';
      status.setAttribute('data-ag-it-ssh-status', '1');
      status.setAttribute('role', 'status');
      status.setAttribute('data-ag-plugin-ui', '1');
      status.setAttribute('data-ag-no-i18n', '1');
      dialog.appendChild(status);
    }
    status.textContent = destination ? copy().sshFilled : copy().sshFormat;
  }

  // -------------------------------------------------------------- file menu

  function menuIcon(name) {
    const paths = {
      attach: '<path d="M8.5 12.5 14 7a2.8 2.8 0 0 0-4-4l-6 6a4.5 4.5 0 0 0 6.4 6.4l6.2-6.2" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" fill="none"/>',
      open: '<path d="M14 4h6v6M20 4l-9 9" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" fill="none"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" fill="none"/>',
      folder: '<path d="M3.5 7.5A1.5 1.5 0 0 1 5 6h4l2 2h8a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 19 18H5a1.5 1.5 0 0 1-1.5-1.5v-9Z" stroke="currentColor" stroke-width="1.7" fill="none"/>',
      copy: '<rect x="8" y="8" width="11" height="11" rx="1.6" stroke="currentColor" stroke-width="1.7" fill="none"/><path d="M16 8V5.6A1.6 1.6 0 0 0 14.4 4H5.6A1.6 1.6 0 0 0 4 5.6v8.8A1.6 1.6 0 0 0 5.6 16H8" stroke="currentColor" stroke-width="1.7" fill="none"/>',
      link: '<path d="M10 14a4 4 0 0 0 5.7 0l2.3-2.3a4 4 0 0 0-5.7-5.7L11 7.3" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" fill="none"/><path d="M14 10a4 4 0 0 0-5.7 0L6 12.3a4 4 0 0 0 5.7 5.7l1.3-1.3" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" fill="none"/>',
      terminal: '<path d="M5 7.5 9.5 12 5 16.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" fill="none"/><path d="M12.5 16.5H19" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" fill="none"/>'
    };
    return `<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">${paths[name] || paths.link}</svg>`;
  }

  function closeFileMenu() {
    fileMenuAbort?.abort?.();
    fileMenuAbort = null;
    if (fileSubmenuTimer) {
      clearTimeout(fileSubmenuTimer);
      fileSubmenuTimer = null;
    }
    fileMenuSub?.remove?.();
    fileMenuSub = null;
    fileMenu?.remove?.();
    fileMenu = null;
  }

  function appLabel(app) {
    const t = copy();
    if (app.id === 'default') return t.defaultApp;
    if (app.id === 'explorer') return app.label === 'Finder' ? 'Finder' : t.fileExplorer;
    if (app.id === 'terminal') return t.terminal;
    if (app.id === 'git-bash') return t.gitBash;
    if (app.id === 'wsl') return t.wsl;
    return app.label;
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      try {
        const area = document.createElement('textarea');
        area.value = text;
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand('copy');
        area.remove();
        return ok;
      } catch (error) {
        return false;
      }
    }
  }

  function ensureAppsLoaded() {
    if (fileMenuAppsPromise) return fileMenuAppsPromise;
    fileMenuAppsPromise = fileRpc('file.openWithList', {}, 10000)
      .then((result) => {
        fileMenuApps = Array.isArray(result?.apps) ? result.apps : [];
        // 应用列表就绪后刷新设置面板里的“默认文件打开方式”下拉文案
        window.__agForestPowerToolsSync?.();
        return fileMenuApps;
      })
      .catch(() => {
        fileMenuApps = [];
        window.__agForestPowerToolsSync?.();
        return fileMenuApps;
      });
    return fileMenuAppsPromise;
  }

  function showFileSubmenu(anchor, apps) {
    fileMenuSub?.remove?.();
    fileMenuSub = null;
    const t = copy();
    const submenu = document.createElement('div');
    submenu.className = 'ag-it-file-submenu';
    submenu.setAttribute('role', 'menu');
    submenu.setAttribute('data-ag-it-file-menu-sub', '1');
    submenu.setAttribute('data-ag-plugin-ui', '1');
    submenu.setAttribute('data-ag-no-i18n', '1');
    const rect = anchor.getBoundingClientRect();
    const width = 204;
    const estimatedHeight = Math.min(340, (apps?.length || 4) * 32 + 18);
    const left = rect.right + width + 4 <= window.innerWidth ? rect.right + 4 : Math.max(8, rect.left - width - 4);
    const top = Math.max(8, Math.min(rect.top - 4, window.innerHeight - estimatedHeight - 8));
    Object.assign(submenu.style, { left: `${left}px`, top: `${top}px` });

    if (apps === null) {
      const loading = document.createElement('div');
      loading.className = 'ag-it-file-menu-empty';
      loading.textContent = t.detecting;
      submenu.appendChild(loading);
    } else if (!apps.length) {
      const empty = document.createElement('div');
      empty.className = 'ag-it-file-menu-empty';
      empty.textContent = t.noApps;
      submenu.appendChild(empty);
    } else {
      const editors = apps.filter((app) => app.kind === 'editor');
      const others = apps.filter((app) => app.kind !== 'editor');
      const append = (app) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'ag-it-file-menu-item';
        button.setAttribute('role', 'menuitem');
        button.setAttribute('data-ag-it-open-with', app.id);
        button.innerHTML = `${menuIcon('open')}<span>${appLabel(app)}</span>`;
        // 当前默认应用右侧加对勾，与 codex 的默认打开位置下拉一致
        if (app.id === prefs.defaultOpenApp) {
          const check = document.createElement('span');
          check.className = 'ag-it-file-menu-check';
          check.setAttribute('aria-hidden', 'true');
          check.textContent = '✓';
          button.appendChild(check);
        }
        button.addEventListener('click', () => {
          const target = fileMenu?.dataset?.uri || '';
          const line = Number(fileMenu?.dataset?.line || 0) || null;
          const column = Number(fileMenu?.dataset?.column || 0) || null;
          closeFileMenu();
          void fileRpc('file.openWith', { uri: target, appId: app.id, line, column }).catch((error) => {
            notify(`${copy().openFailed}\n${String(error?.message || error)}`, 'error');
          });
        });
        submenu.appendChild(button);
      };
      editors.forEach(append);
      if (editors.length && others.length) {
        const separator = document.createElement('div');
        separator.className = 'ag-it-file-menu-sep';
        submenu.appendChild(separator);
      }
      others.forEach(append);
      // codex 的打开菜单在应用列表之后提供“另存为…”；文件夹无文件内容可另存，不显示
      if (!fileMenu?.dataset?.isDirectory) {
        const saveSep = document.createElement('div');
        saveSep.className = 'ag-it-file-menu-sep';
        submenu.appendChild(saveSep);
        const saveButton = document.createElement('button');
        saveButton.type = 'button';
        saveButton.className = 'ag-it-file-menu-item';
        saveButton.setAttribute('role', 'menuitem');
        saveButton.innerHTML = `${menuIcon('copy')}<span>${t.saveAs}</span>`;
        saveButton.addEventListener('click', () => {
          const target = fileMenu?.dataset?.uri || '';
          closeFileMenu();
          void fileRpc('file.saveAs', { uri: target })
            .then((result) => notify(format(t.savedAs, { path: result?.path || '' }), 'success'))
            .catch((error) => {
              notify(`${t.saveAsFailed}\n${String(error?.message || error)}`, 'error');
            });
        });
        submenu.appendChild(saveButton);
      }
    }
    document.body.appendChild(submenu);
    fileMenuSub = submenu;
    submenu.addEventListener('mouseenter', () => {
      if (fileSubmenuTimer) {
        clearTimeout(fileSubmenuTimer);
        fileSubmenuTimer = null;
      }
    });
  }

  // 侧栏工作区面板的常驻“打开”入口（样式对齐 codex 的打开按钮）：
  // 挂在工作区面板头部行，点击时对“最近悬停或当前选中”的树行弹文件菜单。
  // React 会随渲染重建面板 DOM，所以用 MutationObserver 在面板出现/被重建时重新挂载。
  function removeTreeOpenButton() {
    treeOpenButton?.remove?.();
    treeOpenButton = null;
    treeTargetEntry = null;
    if (viewerOpenHost?.isConnected) viewerOpenHost.style.display = 'none';
  }

  function currentTreeTarget() {
    if (treeTargetEntry?.uri && treeTargetEntry.row?.isConnected) return treeTargetEntry;
    treeTargetEntry = null;
    const row = document.querySelector('[data-testid="tab-file-tree-sidebar"] [role="treeitem"][aria-selected="true"]');
    const entry = row ? bridge.fileTreeEntry(row) : null;
    return entry?.uri ? { ...entry, row } : null;
  }

  // 已知应用用可辨识的品牌图标，未知应用退回色块+首字母
  const APP_BRAND_COLORS = {
    windsurf: { bg: '#00C2A8', ch: 'W' },
    trae: { bg: '#E11D48', ch: 'T' },
    sublime: { bg: '#FF9800', ch: 'S' },
    notepadpp: { bg: '#7CB342', ch: 'N' }
  };

  function appIconSvg(id) {
    const svg = (inner) => `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">${inner}</svg>`;
    const rect = (fill) => `<rect width="24" height="24" rx="5" fill="${fill}"/>`;
    switch (id) {
      case 'vscode':
        return svg(`<path fill="#007ACC" d="M23.15 2.587 18.21.21a1.494 1.494 0 0 0-1.705.29l-9.46 8.63-4.21-3.24a1 1 0 0 0-1.27.03l-1.3 1.18a1 1 0 0 0 0 1.49L3.5 11.5.27 14.4a1 1 0 0 0 0 1.49l1.3 1.18a1 1 0 0 0 1.27.03l4.21-3.24 9.46 8.63a1.494 1.494 0 0 0 1.705.29l4.94-2.38c.53-.25.85-.77.85-1.35V3.93c0-.58-.32-1.1-.85-1.35zm-13.2 10.9L18.5 6.1v11.8L9.95 13.487l-.01-.007V9.987z"/>`);
      case 'cursor':
        return svg(`${rect('#1E1E1E')}<path d="M12 4.8 18.4 8.6 12 12.3 5.6 8.6Z" fill="#EDEDED"/><path d="M12 12.3 18.4 8.6v7.4L12 19.6Z" fill="#8F8F8F"/><path d="M12 12.3 5.6 8.6v7.4L12 19.6Z" fill="#4E4E4E"/>`);
      case 'zed':
        return svg(`${rect('#08111B')}<text x="12" y="17.2" text-anchor="middle" font-size="14" font-weight="800" font-family="system-ui" fill="#fff">Z</text>`);
      case 'antigravity':
        return svg(`<defs><linearGradient id="ag-it-ag-gr" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4B6BFB"/><stop offset="1" stop-color="#9B5CFF"/></linearGradient></defs>${rect('url(#ag-it-ag-gr)')}<ellipse cx="12" cy="12" rx="7.4" ry="2.9" fill="none" stroke="#fff" stroke-width="1.5" transform="rotate(-24 12 12)"/><circle cx="12" cy="12" r="2.7" fill="#fff"/>`);
      case 'default':
        // “默认应用”用彩点文件夹图标，对齐 codex 的彩色文件夹
        return svg(`<path d="M3 7.2C3 6 4 5 5.2 5h4.1c.5 0 1 .2 1.4.6l1.2 1.2c.4.4.9.6 1.4.6h5.5C20 7.4 21 8.4 21 9.6v7.2c0 1.2-1 2.2-2.2 2.2H5.2C4 19 3 18 3 16.8Z" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="9" cy="13.6" r="1.5" fill="#EA4335"/><circle cx="13" cy="13.6" r="1.5" fill="#FBBC05"/><circle cx="17" cy="13.6" r="1.5" fill="#34A853"/><circle cx="11" cy="16.2" r="0"/><circle cx="15" cy="11" r="1.5" fill="#4285F4"/>`);
      case 'explorer':
        return svg(`<path d="M3 7.2C3 6 4 5 5.2 5h4.1c.5 0 1 .2 1.4.6l1.2 1.2c.4.4.9.6 1.4.6h5.5C20 7.4 21 8.4 21 9.6v7.2c0 1.2-1 2.2-2.2 2.2H5.2C4 19 3 18 3 16.8Z" fill="#FFC53D" stroke="#E8A317" stroke-width="1.2"/><path d="M3 9.5h18v1H3z" fill="#E8A317" opacity=".55"/>`);
      case 'terminal':
        return svg(`${rect('#2B2F36')}<path d="M6 8.5 10 12l-4 3.5" stroke="#fff" stroke-width="1.6" stroke-linecap="round" fill="none"/><path d="M12 15.5h6" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/>`);
      case 'git-bash':
        return svg(`${rect('#1E1E1E')}<path d="M6 8.5 10 12l-4 3.5" stroke="#F05033" stroke-width="1.6" stroke-linecap="round" fill="none"/><path d="M12 15.5h6" stroke="#D4D4D4" stroke-width="1.6" stroke-linecap="round"/>`);
      case 'wsl':
        return svg(`${rect('#2B2F36')}<ellipse cx="12" cy="13.4" rx="5.4" ry="7" fill="#1A1A1A"/><ellipse cx="12" cy="15.6" rx="3" ry="4.4" fill="#F5F5F5"/><circle cx="12" cy="7.6" r="3.4" fill="#1A1A1A"/><path d="M10.6 8.2h2.8l-1.4 1.8Z" fill="#F0A63C"/>`);
      default: {
        const app = (fileMenuApps || []).find((item) => item.id === id);
        const brand = APP_BRAND_COLORS[id];
        const bg = brand?.bg || '#6B7280';
        const ch = brand?.ch || String(app?.label || id || '?').trim().charAt(0).toUpperCase();
        return svg(`${rect(bg)}<text x="12" y="16.6" text-anchor="middle" font-size="11" font-weight="700" font-family="system-ui" fill="#fff">${ch}</text>`);
      }
    }
  }

  function menuAppIconHtml() {
    const id = prefs.defaultOpenApp;
    return `<span class="ag-it-tree-open-app-icon" data-app="${id}">${appIconSvg(id)}</span>`;
  }

  // 查看器当前文件：面包屑文件 crumb 的祖先元素直接带 data-uri 属性
  // （file:///…），目录标记从 crumb 的 fiber props.isDirectory 读取。
  function viewerFileTarget() {
    const found = findViewerToolbar();
    if (!found) return null;
    const holder = found.crumb?.closest?.('[data-uri]');
    const uri = holder?.getAttribute?.('data-uri') || '';
    if (!uri) return null;
    let isDirectory = false;
    const fiberKey = Object.keys(found.crumb).find((k) => k.startsWith('__reactFiber$'));
    for (let node = fiberKey ? found.crumb[fiberKey] : null, depth = 0; node && depth < 14 && !isDirectory; node = node.return, depth += 1) {
      const props = node.memoizedProps;
      if (props && typeof props === 'object' && typeof props.isDirectory === 'boolean') isDirectory = props.isDirectory;
    }
    return { uri, isDirectory };
  }

  // 按钮下拉 = codex 式纯“打开文件”菜单：检测到的编辑器 + 默认应用 + 终端类，
  // 分割线后是打开所在文件夹与另存为；不含右键菜单里的引用/复制等功能。
  function showTreeOpenMenu({ x, y, uri, isDirectory }) {
    closeFileMenu();
    const t = copy();
    const menu = document.createElement('div');
    menu.className = 'ag-it-file-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('data-ag-it-open-menu', '1');
    menu.setAttribute('data-ag-plugin-ui', '1');
    menu.setAttribute('data-ag-no-i18n', '1');
    menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - 248))}px`;
    menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - 80))}px`;
    fileMenu = menu;

    const openWith = (appId) => {
      closeFileMenu();
      void fileRpc('file.openWith', { uri, appId }).catch((error) => {
        notify(`${copy().openFailed}\n${String(error?.message || error)}`, 'error');
      });
    };
    const appendApp = (appId, label) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'ag-it-file-menu-item';
      button.setAttribute('role', 'menuitem');
      button.innerHTML = `<span class="ag-it-menu-app-icon">${appIconSvg(appId)}</span><span>${label}</span>`;
      if (prefs.defaultOpenApp === appId) {
        const check = document.createElement('span');
        check.className = 'ag-it-file-menu-check';
        check.textContent = '✓';
        button.appendChild(check);
      }
      button.addEventListener('click', () => openWith(appId));
      menu.appendChild(button);
      return button;
    };
    const appendSep = () => {
      const sep = document.createElement('div');
      sep.className = 'ag-it-file-menu-sep';
      menu.appendChild(sep);
    };
    const appendAction = (label, iconId, onClick) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'ag-it-file-menu-item';
      button.setAttribute('role', 'menuitem');
      button.innerHTML = `<span class="ag-it-menu-app-icon">${appIconSvg(iconId)}</span><span>${label}</span>`;
      button.addEventListener('click', onClick);
      menu.appendChild(button);
    };

    const editors = (fileMenuApps || []).filter((app) => app.kind === 'editor');
    const others = (fileMenuApps || []).filter((app) => app.kind !== 'editor');
    editors.forEach((app) => appendApp(app.id, appLabel(app)));
    appendApp('default', t.defaultApp);
    // 终端类入口固定跟在默认应用后，顺序对齐 codex（Default app → Terminal → Git Bash）
    for (const id of ['terminal', 'git-bash', 'wsl']) {
      if (id !== 'default' && (others.some((app) => app.id === id) || fileMenuApps === null)) appendApp(id, appLabel({ id, label: '' }));
    }
    appendSep();
    appendAction(t.reveal, 'explorer', () => {
      closeFileMenu();
      void fileRpc('file.reveal', { uri }).catch((error) => {
        notify(`${copy().revealFailed}\n${String(error?.message || error)}`, 'error');
      });
    });
    if (!isDirectory) {
      appendSep();
      appendAction(t.saveAs, 'copy', () => {
        closeFileMenu();
        void fileRpc('file.saveAs', { uri })
          .then((result) => notify(format(t.savedAs, { path: result?.path || '' }), 'success'))
          .catch((error) => {
            notify(`${t.saveAsFailed}\n${String(error?.message || error)}`, 'error');
          });
      });
    }
    document.body.appendChild(menu);
    fileMenu = menu;
    // 应用列表未就绪时先渲染固定项，就绪后重建一次保持菜单打开
    if (fileMenuApps === null) {
      void ensureAppsLoaded().then((apps) => {
        if (fileMenu === menu && apps?.length) showTreeOpenMenu({ x, y, uri, isDirectory });
      });
    }
  }

  // 查看器工具行锚点：右侧 agy-button-icon-lg 图标簇（⋮ 更多 ⟳ ☰）+
  // 同一行左侧带 data-uri 的面包屑 crumb 按钮。按叶子文本反查行会把
  // 标签条/聊天消息里的文件名也当工具行，所以锚定应用自己的按钮类。
  function findViewerToolbar() {
    const items = [...document.querySelectorAll('button.agy-button-icon-lg')]
      .map((b) => ({ b, r: b.getBoundingClientRect() }))
      .filter((x) => x.r.width > 0 && x.r.y >= 20 && x.r.y <= 120);
    const rows = [];
    for (const item of items) {
      let row = rows.find((r) => Math.abs(r.y - item.r.y) <= 6);
      if (!row) {
        row = { y: item.r.y, items: [] };
        rows.push(row);
      }
      row.items.push(item);
    }
    for (const row of rows) {
      const sorted = row.items.sort((a, b) => a.r.x - b.r.x);
      if (sorted.length < 2) continue;
      // 同行左侧、祖先带 data-uri 的 crumb 才是面包屑（排除聊天/标签条）
      const crumbs = [...document.querySelectorAll('button')].filter((b) => {
        const r = b.getBoundingClientRect();
        return r.width > 0 && Math.abs(r.y - row.y) <= 10 && r.right <= sorted[0].r.left + 4 && b.closest('[data-uri]');
      });
      if (crumbs.length < 2) continue;
      crumbs.sort((a, b) => a.getBoundingClientRect().x - b.getBoundingClientRect().x);
      return {
        top: Math.min(...sorted.map((i) => i.r.top)),
        height: Math.max(...sorted.map((i) => i.r.height)),
        before: sorted[0].b,
        crumb: crumbs[crumbs.length - 1]
      };
    }
    return null;
  }

  // 按钮挂在自己顶层的 overlay 容器里（fixed 定位盖在工具行 ⋮ 左侧），
  // 绝不直接 insert 到 React 管理的行内：React 重渲染会把外来节点删掉，
  // observer 再插回会形成微任务乒乓风暴，直接饿死主线程（已实际发生过）。
  function ensureViewerOpenHost() {
    if (viewerOpenHost?.isConnected) return viewerOpenHost;
    viewerOpenHost?.remove?.();
    viewerOpenHost = document.createElement('div');
    viewerOpenHost.id = 'ag-it-viewer-open-host';
    viewerOpenHost.setAttribute('data-ag-plugin-ui', '1');
    viewerOpenHost.setAttribute('data-ag-no-i18n', '1');
    document.body.appendChild(viewerOpenHost);
    return viewerOpenHost;
  }

  function buildTreeOpenButton() {
    treeOpenButton = document.createElement('button');
    treeOpenButton.type = 'button';
    treeOpenButton.className = 'ag-it-tree-open-btn';
    treeOpenButton.setAttribute('data-ag-plugin-ui', '1');
    treeOpenButton.setAttribute('data-ag-no-i18n', '1');
    treeOpenButton.setAttribute('aria-haspopup', 'menu');
    treeOpenButton.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (fileMenu) {
        closeFileMenu();
        return;
      }
      // 目标文件优先取查看器当前面包屑文件，回退最近悬停/选中的树行
      const entry = viewerFileTarget() || currentTreeTarget();
      if (!entry?.uri) {
        notify(copy().openNoTarget, 'error');
        return;
      }
      const rect = treeOpenButton.getBoundingClientRect();
      showTreeOpenMenu({ x: rect.left, y: rect.bottom + 6, uri: entry.uri, isDirectory: Boolean(entry.isDirectory) });
    });
    return treeOpenButton;
  }

  // 自熔断只统计真实写样式/显隐的有效动作：正常打字、渲染下每 120ms 一次 ensure 是
  // 廉价空转；连续高频改样式/显隐才是与宿主渲染形成的乒乓，超阈值停用保住宿主可用性。
  function markEnsureRun() {
    const now = Date.now();
    ensureRuns = ensureRuns.filter((ts) => now - ts < 5000);
    ensureRuns.push(now);
    if (ensureRuns.length > 60) viewerOpenDisabled = true;
  }

  function ensureTreeOpenButton() {
    if (disposed || !prefs.fileMenu || viewerOpenDisabled) return;
    const host = ensureViewerOpenHost();
    const found = findViewerToolbar();
    if (!found) {
      // 查看器未打开时只隐藏 overlay，不在 React 树里增删任何节点
      if (host.style.display !== 'none') {
        markEnsureRun();
        host.style.display = 'none';
      }
      if (treeOpenButton?.isConnected) {
        markEnsureRun();
        treeOpenButton.remove();
        treeOpenButton = null;
      }
      return;
    }
    if (!treeOpenButton || !treeOpenButton.isConnected) {
      treeOpenButton?.remove?.();
      buildTreeOpenButton();
      host.appendChild(treeOpenButton);
    }
    const t = copy();
    treeOpenButton.setAttribute('aria-label', t.openButtonAria);
    treeOpenButton.setAttribute('title', t.openButtonAria);
    const markup = `${menuAppIconHtml()}<span>${t.openButtonLabel}</span><span class="ag-it-tree-open-chevron">⌄</span>`;
    if (treeOpenButton.dataset.markup !== markup) {
      treeOpenButton.innerHTML = markup;
      treeOpenButton.dataset.markup = markup;
    }
    const anchorRect = found.before.getBoundingClientRect();
    const width = treeOpenButton.offsetWidth || 64;
    const height = treeOpenButton.offsetHeight || 26;
    const left = Math.round(Math.max(4, anchorRect.left - width - 6));
    const top = Math.round(found.top + (found.height - height) / 2);
    // 位置没变就不写样式，避免“写样式→触发 observer→再定位”的自触发循环
    if (host.style.display !== '' || Math.abs(hostX - left) > 0.5 || Math.abs(hostY - top) > 0.5) {
      markEnsureRun();
      hostX = left;
      hostY = top;
      host.style.display = '';
      host.style.left = `${left}px`;
      host.style.top = `${top}px`;
    }
  }

  function startTreeObserver() {
    if (treeObserver || typeof MutationObserver !== 'function') return;
    let timer = null;
    // 宏任务防抖：observer 回调是微任务，微任务里改 DOM 会立即再次触发
    // observer 形成不交还主线程的风暴；setTimeout 让每轮都回到事件循环。
    treeObserver = new MutationObserver(() => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        ensureTreeOpenButton();
      }, 120);
    });
    treeObserver.observe(document.body, { childList: true, subtree: true });
  }

  function onTreeRowHover(event) {
    if (disposed || !prefs.fileMenu) return;
    const row = event.target?.closest?.('[data-testid="tab-file-tree-sidebar"] [role="treeitem"]');
    if (!row) return;
    const entry = bridge.fileTreeEntry(row);
    if (entry?.uri) treeTargetEntry = { ...entry, row };
  }

  function showFileMenu({ x, y, uri, isDirectory = false, source }) {
    closeFileMenu();
    const t = copy();
    const parsed = bridge.parseFileUriAnchor(uri);
    const menu = document.createElement('div');
    menu.className = 'ag-it-file-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('data-ag-it-file-menu', '1');
    menu.setAttribute('data-ag-plugin-ui', '1');
    menu.setAttribute('data-ag-no-i18n', '1');
    menu.dataset.uri = parsed.uri || uri;
    menu.dataset.line = parsed.line ? String(parsed.line) : '';
    menu.dataset.column = parsed.column ? String(parsed.column) : '';
    menu.dataset.isDirectory = isDirectory ? '1' : '';
    fileMenu = menu;

    const appendItem = (label, icon, onClick, testid) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'ag-it-file-menu-item';
      button.setAttribute('role', 'menuitem');
      if (testid) button.setAttribute('data-ag-it-file-action', testid);
      button.innerHTML = `${menuIcon(icon)}<span>${label}</span>`;
      button.addEventListener('click', onClick);
      menu.appendChild(button);
      return button;
    };

    appendItem(t.attach, 'attach', () => {
      const target = menu.dataset.uri;
      closeFileMenu();
      void fileRpc('file.attach', { uri: target, isDirectory: Boolean(isDirectory) })
        .then((file) => bridge.attachFileToComposer(file, source))
        .catch((error) => notify(`${t.attachFailed}\n${String(error?.message || error)}`, 'error'));
    }, 'attach');

    const openRow = document.createElement('div');
    openRow.className = 'ag-it-file-menu-row';
    const openButton = document.createElement('button');
    openButton.type = 'button';
    openButton.className = 'ag-it-file-menu-item';
    openButton.setAttribute('role', 'menuitem');
    openButton.setAttribute('data-ag-it-file-action', 'open-with');
    openButton.innerHTML = `${menuIcon('open')}<span>${t.openWith}</span><span class="ag-it-file-menu-chevron">›</span>`;
    openRow.appendChild(openButton);
    menu.appendChild(openRow);
    let appsRequested = false;
    const revealSubmenu = () => {
      showFileSubmenu(openRow, fileMenuApps);
      if (!appsRequested) {
        appsRequested = true;
        void ensureAppsLoaded().then((apps) => {
          if (fileMenu && openRow.isConnected) showFileSubmenu(openRow, apps);
        });
      }
    };
    openButton.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      revealSubmenu();
    });
    openRow.addEventListener('mouseenter', () => {
      if (fileSubmenuTimer) clearTimeout(fileSubmenuTimer);
      revealSubmenu();
    });
    openRow.addEventListener('mouseleave', () => {
      if (fileSubmenuTimer) clearTimeout(fileSubmenuTimer);
      fileSubmenuTimer = setTimeout(() => {
        fileSubmenuTimer = null;
        fileMenuSub?.remove?.();
        fileMenuSub = null;
      }, 180);
    });

    appendItem(t.reveal, 'folder', () => {
      const target = menu.dataset.uri;
      closeFileMenu();
      void fileRpc('file.reveal', { uri: target }).catch((error) => {
        notify(`${t.revealFailed}\n${String(error?.message || error)}`, 'error');
      });
    }, 'reveal');

    appendItem(t.copyFile, 'copy', () => {
      const target = menu.dataset.uri;
      closeFileMenu();
      void fileRpc('file.copy', { uri: target })
        .then(() => notify(t.copiedFile, 'success'))
        .catch((error) => notify(`${t.copyFailed}\n${String(error?.message || error)}`, 'error'));
    }, 'copy-file');

    appendItem(t.copyPath, 'link', () => {
      const target = menu.dataset.uri;
      closeFileMenu();
      void fileRpc('file.path', { uri: target })
        .then((result) => copyText(result.path).then((ok) => {
          notify(ok ? `${t.copiedPath}\n${result.path}` : t.copyFailed, ok ? 'success' : 'error');
        }))
        .catch((error) => notify(`${t.copyFailed}\n${String(error?.message || error)}`, 'error'));
    }, 'copy-path');

    document.body.appendChild(menu);
    const rect = menu.getBoundingClientRect();
    const left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8));
    const top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8));
    Object.assign(menu.style, { left: `${left}px`, top: `${top}px` });

    fileMenuAbort = typeof AbortController === 'function' ? new AbortController() : null;
    const signal = fileMenuAbort?.signal;
    document.addEventListener('pointerdown', (event) => {
      // 常驻“打开”按钮自身负责开关菜单，不在此处被关闭
      if (event.target?.closest?.('[data-ag-it-file-menu], [data-ag-it-file-menu-sub], .ag-it-tree-open-btn')) return;
      closeFileMenu();
    }, { capture: true, signal });
    document.addEventListener('scroll', () => closeFileMenu(), { capture: true, signal });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') closeFileMenu();
    }, { capture: true, signal });
    window.addEventListener('blur', () => closeFileMenu(), { signal });
  }

  function onContextMenu(event) {
    if (disposed || !prefs.fileMenu || event.defaultPrevented) return;
    const link = event.target?.closest?.(
      '[data-testid="agent-response"] [data-uri^="file://"], [data-testid="agent-response"] a[href^="file://"], [data-testid="user-input-step"] [data-uri^="file://"], [data-testid="user-input-step"] a[href^="file://"]'
    );
    if (link) {
      const uri = link.getAttribute('data-uri') || link.getAttribute('href') || '';
      if (!uri) return;
      event.preventDefault();
      event.stopPropagation();
      showFileMenu({ x: event.clientX, y: event.clientY, uri, source: link });
      return;
    }
    const treeRow = event.target?.closest?.('[role="treeitem"]');
    if (treeRow) {
      const entry = bridge.fileTreeEntry(treeRow);
      if (!entry?.uri) return;
      event.preventDefault();
      event.stopPropagation();
      showFileMenu({
        x: event.clientX,
        y: event.clientY,
        uri: entry.uri,
        isDirectory: Boolean(entry.isDirectory),
        source: treeRow
      });
    }
  }

  // ---------------------------------------------------------------- settings

  function settingSpecs() {
    const t = copy();
    return [
      { key: 'paste', label: t.pasteSetting, description: t.pasteSettingDesc },
      { key: 'oversizedDrop', label: t.oversizedSetting, description: t.oversizedSettingDesc },
      { key: 'folderDrop', label: t.folderSetting, description: t.folderSettingDesc },
      { key: 'fileMenu', label: t.fileMenuSetting, description: t.fileMenuSettingDesc },
      { key: 'sshPaste', label: t.sshSetting, description: t.sshSettingDesc }
    ];
  }

  function registerSettings() {
    if (settingsRegistered) return;
    const register = window.__agForestPowerToolsRegisterSetting;
    if (typeof register !== 'function') return;
    for (const spec of settingSpecs()) {
      const unregister = register({
        key: `input.${spec.key}`,
        label: spec.label,
        description: spec.description,
        checked: () => Boolean(prefs[spec.key]),
        onToggle: () => setPrefs({ [spec.key]: !prefs[spec.key] })
      });
      if (typeof unregister === 'function') settingsUnregister.push(unregister);
    }
    const t = copy();
    const unregister = register({
      key: 'input.defaultOpenApp',
      label: t.defaultOpenSetting,
      description: t.defaultOpenSettingDesc,
      type: 'select',
      value: () => prefs.defaultOpenApp,
      options: () => {
        if (!fileMenuAppsPromise) void ensureAppsLoaded();
        return fileMenuApps ? fileMenuApps.map((app) => ({ value: app.id, label: appLabel(app) })) : null;
      },
      onChange: (value) => setPrefs({ defaultOpenApp: value })
    });
    if (typeof unregister === 'function') settingsUnregister.push(unregister);
    settingsRegistered = true;
  }

  function setPrefs(patch) {
    prefs = normalizePrefs({ ...prefs, ...patch });
    savePrefs();
    if (!prefs.fileMenu) {
      closeFileMenu();
      removeTreeOpenButton();
    } else {
      ensureTreeOpenButton();
    }
    if (!prefs.folderDrop) hideSidebarOverlay();
    window.__agForestPowerToolsSync?.();
  }

  function handleStorage(event) {
    if (disposed || event?.key !== PREFS_STORAGE_KEY) return;
    prefs = readPrefs();
    if (!prefs.fileMenu) {
      closeFileMenu();
      removeTreeOpenButton();
    } else {
      ensureTreeOpenButton();
    }
    if (!prefs.folderDrop) hideSidebarOverlay();
    window.__agForestPowerToolsSync?.();
  }

  // ------------------------------------------------------------- lifecycle

  function teardown() {
    if (disposed) return;
    disposed = true;
    controller?.abort?.();
    hideSidebarOverlay();
    treeObserver?.disconnect?.();
    treeObserver = null;
    removeTreeOpenButton();
    viewerOpenHost?.remove?.();
    viewerOpenHost = null;
    closeFileMenu();
    cancelHighlight?.();
    cancelHighlight = null;
    for (const unregister of settingsUnregister) {
      try {
        unregister();
      } catch (e) {}
    }
    settingsUnregister = [];
    settingsRegistered = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = null;
    document.getElementById('ag-it-toast')?.remove();
    try {
      delete window.__agForestInputToolsTeardown;
      delete window.__agForestInputToolsSync;
      delete window.__agForestInputTools;
    } catch (e) {
      window.__agForestInputToolsTeardown = null;
      window.__agForestInputToolsSync = null;
      window.__agForestInputTools = null;
    }
  }

  window.__agForestInputToolsTeardown = teardown;
  window.__agForestInputToolsSync = () => {
    if (!disposed) registerSettings();
  };
  window.__agForestInputTools = {
    get: () => ({
      ...prefs,
      fileBridge: Boolean(window.__AG_FOREST_FILE_BRIDGE__?.port),
      fileMenuOpen: Boolean(fileMenu),
      sidebarOverlay: Boolean(sidebarOverlay)
    }),
    set: setPrefs,
    sync: () => window.__agForestInputToolsSync?.(),
    closeFileMenu,
    teardown
  };

  if (ctx && ctx.__agForestPowerToolsExposeForTest) {
    ctx.__agForestInputToolsExports = {
      DEFAULT_PREFS,
      PASTE_THRESHOLD,
      OVERSIZED_THRESHOLD_BYTES,
      normalizePrefs,
      readPrefs,
      savePrefs,
      setPrefs,
      copy,
      sshCommandDestination,
      findComposerPasteTarget,
      isComposerMediaFile,
      partitionDroppedFiles,
      extractDroppedEntries,
      getPrefs: () => ({ ...prefs })
    };
  }

  registerSettings();
  startTreeObserver();
  ensureTreeOpenButton();
  // 布局变化（面板折叠/滚动/缩放）时 overlay 需要跟着工具行走
  window.addEventListener?.('resize', ensureTreeOpenButton, { passive: true, signal });
  document.addEventListener('scroll', ensureTreeOpenButton, { capture: true, passive: true, signal });
  window.addEventListener?.('storage', handleStorage, { signal });
  document.addEventListener('paste', onPaste, { capture: true, signal });
  document.addEventListener('paste', onSshPaste, { capture: true, signal });
  document.addEventListener('dragstart', () => {
    internalDragActive = true;
    hideSidebarOverlay();
  }, { capture: true, signal });
  document.addEventListener('dragend', () => {
    internalDragActive = false;
    hideSidebarOverlay();
  }, { capture: true, signal });
  document.addEventListener('dragenter', onSidebarDragOver, { capture: true, signal });
  document.addEventListener('dragover', onSidebarDragOver, { capture: true, signal });
  document.addEventListener('dragleave', onSidebarDragLeave, { capture: true, signal });
  document.addEventListener('drop', onSidebarDrop, { capture: true, signal });
  document.addEventListener('drop', onComposerDrop, { capture: true, signal });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') hideSidebarOverlay();
  }, { capture: true, signal });
  document.addEventListener('contextmenu', onContextMenu, { capture: true, signal });
  document.addEventListener('mouseover', onTreeRowHover, { capture: true, signal });
  window.addEventListener?.('blur', () => {
    internalDragActive = false;
    hideSidebarOverlay();
  }, { signal });

  if (typeof ctx?.onCleanup === 'function') ctx.onCleanup(teardown);

  if (document.body) {
    registerSettings();
  } else {
    document.addEventListener('DOMContentLoaded', registerSettings, { once: true, signal });
  }
})(typeof ctx !== 'undefined' ? ctx : undefined);
