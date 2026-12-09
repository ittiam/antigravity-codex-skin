/**
 * 幽林深色 · Antigravity 原生能力桥
 *
 * Native conversation fork / edit behavior adapted from WhiteBr1ck/agy-powertools
 * (MIT License). The host bundles its protobuf schemas and Lexical converters as
 * minified globals; their names change between Antigravity builds, so resolve
 * them by function shape at runtime instead of hard-coding exports.
 */
(function (ctx) {
  'use strict';

  const win = typeof window !== 'undefined' ? window : globalThis;
  const doc = typeof document !== 'undefined' ? document : null;
  let symbolCache = null;
  let symbolCheckedAt = 0;
  let symbolTtl = 0;

  function callable(value) {
    try {
      for (let i = 0; i < 3 && value && typeof value !== 'function'; i++) {
        if (value.$$typeof === Symbol.for('react.forward_ref')) value = value.render;
        else if (value.$$typeof === Symbol.for('react.memo')) value = value.type;
        else return null;
      }
      return typeof value === 'function' ? value : null;
    } catch (e) {
      return null;
    }
  }

  function functionSource(value) {
    const fn = callable(value);
    if (!fn) return '';
    try {
      return Function.prototype.toString.call(fn);
    } catch (e) {
      return '';
    }
  }

  function uniqueMatches(candidates, test) {
    const matches = candidates.filter((entry) => test(entry.source, entry.value));
    return [...new Map(matches.map((entry) => [entry.callable, entry])).values()];
  }

  // 2.39.0+ 的宿主把符号收进 Closure-IIFE，daemon 经 CDP 把闭包作用域导出到
  // __agyScopeExports（上游同名的还有 __agyScopeOriginals）；解析时 bag 优先于
  // globalThis，同名以 bag 为准。
  function collectEntries() {
    const entries = [];
    const seen = new Set();
    for (const bag of [win.__agyScopeExports, win.__agyScopeOriginals]) {
      if (!bag || typeof bag !== 'object') continue;
      for (const name of Object.keys(bag)) {
        if (seen.has(name)) continue;
        seen.add(name);
        entries.push({ name, value: bag[name] });
      }
    }
    for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(globalThis))) {
      if (!('value' in descriptor) || seen.has(name)) continue;
      seen.add(name);
      entries.push({ name, value: descriptor.value });
    }
    return entries;
  }

  function bagReady() {
    for (const bag of [win.__agyScopeExports, win.__agyScopeOriginals]) {
      if (bag && typeof bag === 'object' && Object.keys(bag).length) return true;
    }
    return false;
  }

  // Resolving walks every exported global (about 13k functions on 2.37.0) once.
  // Keep the result for the page lifetime; a host upgrade reloads the page.
  function resolveSymbols({ refresh = false } = {}) {
    if (!refresh && symbolCache && Date.now() - symbolCheckedAt < symbolTtl) return symbolCache;
    const entries = collectEntries();
    const functions = entries
      .filter((entry) => entry.name !== 'resolveSymbols')
      .map((entry) => ({ ...entry, callable: callable(entry.value), source: functionSource(entry.value) }))
      .filter((entry) => entry.source);
    const result = {};
    const assign = (key, test) => {
      const found = uniqueMatches(functions, test);
      if (found.length === 1) result[key] = found[0].value;
    };
    assign('HU', (source) => source.includes('sourceTrajectoryStepInfo?.stepIndex') && source.length < 150);
    assign(
      'IJ',
      (source) =>
        source.includes('._dirtyElements') &&
        source.includes('._dirtyLeaves') &&
        source.includes('._parsed=!0') &&
        source.includes('JSON.parse')
    );
    assign(
      'LN',
      (source) =>
        source.includes('JSON.stringify') &&
        source.includes('version:1') &&
        ((source.includes('contextScope') && source.includes('chunk.case')) ||
          (source.includes('singleParagraph') && source.includes('type:"root"')))
    );
    assign('Wb', (source) =>
      source.includes('.$typeName=') &&
      source.includes('.members') &&
      source.includes('oneof') &&
      source.includes('Object.create')
    );
    assign(
      'MUa',
      (source) =>
        source.includes('ContextScopeItemSchema') &&
        source.includes('absoluteUri:') &&
        !source.includes('switch(') &&
        source.length < 220 &&
        /^\s*function\s+[\w$]+\(\w+,\w+\)\{[\w$]+\(\w+,/.test(source)
    );
    assign(
      'Shd',
      (source) =>
        source.includes('ContextScopeItemSchema') &&
        /scopeItem:\{case:[A-Za-z_$]/.test(source) &&
        source.includes('absoluteUri:') &&
        !source.includes('switch(') &&
        source.length < 200
    );
    assign(
      'Gy',
      (source) =>
        source.includes('.isCollapsed()') &&
        source.includes('.insertNodes(') &&
        source.includes('discrete:!0') &&
        source.length < 300
    );
    assign(
      'createProjectMsg',
      (source) =>
        source.includes('projectResources:{resources:') &&
        source.includes('isWorkspaceOnly:') &&
        source.includes('fileAccessPolicy:') &&
        source.length < 400
    );
    // bag 与 globalThis 可能以不同名字持有同一 schema 对象，先按值去重再判定唯一性。
    const schema = (property) => {
      const found = entries.filter((entry) => {
        try {
          return (
            entry.value &&
            typeof entry.value === 'object' &&
            Object.getOwnPropertyDescriptor(entry.value, property)?.value
          );
        } catch (e) {
          return false;
        }
      });
      const unique = [...new Map(found.map((entry) => [entry.value, entry])).values()];
      return unique.length === 1 ? unique[0].value : null;
    };
    const annotations = schema('ConversationAnnotationsSchema');
    const cascade = schema('CascadeConfigSchema');
    if (annotations) result.YF = annotations;
    if (cascade) result.I = cascade;
    symbolCache = result;
    symbolCheckedAt = Date.now();
    // 闭包导出未就绪时空结果可能只是时机问题，只短缓存 5s 等下一次解析；
    // 导出就绪后结果稳定，恢复 60s 缓存。
    symbolTtl = bagReady() ? 60000 : 5000;
    return result;
  }

  function getSymbols(options) {
    try {
      return resolveSymbols(options);
    } catch (e) {
      return {};
    }
  }

  function fiberOf(element) {
    if (!element) return null;
    const key = Object.keys(element).find((name) => name.startsWith('__reactFiber$'));
    return key ? element[key] : null;
  }

  // React context values live on ancestor fibers' dependencies, not on the DOM.
  function providersOf(element, maxDepth = 44) {
    const result = [];
    for (let fiberNode = fiberOf(element); fiberNode; fiberNode = fiberNode.return) {
      let depth = 0;
      for (let current = fiberNode; current && depth < maxDepth; current = current.return, depth++) {
        if (current.tag === 10 && current.memoizedProps?.value !== undefined) {
          result.push(current.memoizedProps.value);
        }
        for (let context = current.dependencies?.firstContext; context; context = context.next) {
          if (context.memoizedValue !== undefined) result.push(context.memoizedValue);
        }
      }
      break;
    }
    const seen = new Set();
    return result.filter((value) => {
      if (!value || typeof value !== 'object') return false;
      if (seen.has(value)) return false;
      seen.add(value);
      return true;
    });
  }

  function findProvider(element, predicate) {
    // Portal menus render directly under body and have no React fiber of their own.
    // Fall back to the current conversation / composer / sidebar roots, which sit
    // inside the provider tree that owns the conversation and router services.
    const candidates = [
      element,
      doc?.querySelector?.('[data-testid="agent-input-box"]'),
      doc?.querySelector?.('[data-testid="conversation-view"]'),
      doc?.querySelector?.('[data-testid="conversation-list-sidebar"]'),
      doc?.body,
      doc?.documentElement
    ].filter(Boolean);
    const visited = new Set();
    for (const source of candidates) {
      if (visited.has(source)) continue;
      visited.add(source);
      for (const value of providersOf(source)) {
        try {
          if (predicate(value)) return value;
        } catch (e) {}
      }
    }
    return null;
  }

  function getUserMessage(element) {
    for (let fiberNode = fiberOf(element); fiberNode; fiberNode = fiberNode.return) {
      const props = fiberNode.memoizedProps;
      if (props?.step?.items && props.metadata && props.cascadeId) return props;
    }
    return null;
  }

  function getStepIndex(metadata) {
    const symbols = getSymbols();
    try {
      if (typeof symbols.HU === 'function') {
        const value = symbols.HU(metadata);
        if (Number.isInteger(value)) return value;
      }
    } catch (e) {}
    const fallback =
      metadata?.sourceTrajectoryStepInfo?.stepIndex ??
      metadata?.stepIndex ??
      metadata?.sourceTrajectoryStepInfo?.metadataIndex;
    return Number.isInteger(fallback) ? fallback : -1;
  }

  function getChatContext(element) {
    return findProvider(
      element,
      (value) =>
        typeof value?.sendMessage === 'function' &&
        typeof value?.stepHandler?.revertToIndex === 'function' &&
        value?.inputBoxRef
    );
  }

  function getService(element) {
    return (
      findProvider(element, (value) => typeof value?.forkConversation === 'function') ||
      findProvider(element, (value) => typeof value?.sendUserCascadeMessage === 'function')
    );
  }

  function getRouter(element) {
    return findProvider(element, (value) => typeof value?.navigate === 'function' && value?.buildLocation);
  }

  function getStore(element) {
    const holder = findProvider(
      element,
      (value) =>
        (value?.store && typeof value.store.getState === 'function' && typeof value.store.subscribe === 'function') ||
        (typeof value?.getState === 'function' && typeof value?.subscribe === 'function')
    );
    return holder?.store || holder || null;
  }

  // userStatus（邮箱/头像/套餐）挂在 #root 深处的全局 context 上，侧栏按钮向上走
  // 不到，必须从容器 fiber 向下遍历；结果与登录态相关，只短缓存。
  const USER_STATUS_TTL_MS = 10000;
  let userStatusCache = null;
  let userStatusCheckedAt = 0;

  function hydrateUserStatus(status) {
    if (!status || typeof status !== 'object') return null;
    const tier =
      status.userTier && typeof status.userTier === 'object'
        ? {
            id: typeof status.userTier.id === 'string' ? status.userTier.id : '',
            name: typeof status.userTier.name === 'string' ? status.userTier.name : ''
          }
        : null;
    const user = {
      email: typeof status.email === 'string' ? status.email : '',
      name: typeof status.name === 'string' ? status.name : '',
      avatarUrl: typeof status.profilePictureUrl === 'string' ? status.profilePictureUrl : '',
      tier
    };
    if (!user.email && !user.name) return null;
    return user;
  }

  function getUserStatus() {
    const now = Date.now();
    if (userStatusCache !== null && now - userStatusCheckedAt < USER_STATUS_TTL_MS) return userStatusCache;
    userStatusCheckedAt = now;
    let found = null;
    try {
      const root = doc?.getElementById?.('root');
      const key = root && Object.keys(root).find((name) => name.startsWith('__reactContainer$') || name.startsWith('__reactFiber$'));
      let start = key ? root[key] : null;
      if (start?.current) start = start.current;
      if (start) {
        // 深度优先，child 先出栈，尽快触达根附近的深层 context。
        const stack = [start];
        const seen = new Set();
        for (let guard = 0; stack.length && guard < 1500 && !found; guard += 1) {
          const node = stack.pop();
          if (!node || seen.has(node)) continue;
          seen.add(node);
          if (node.tag === 10 && node.memoizedProps?.value?.userStatus !== undefined) {
            found = hydrateUserStatus(node.memoizedProps.value.userStatus);
            if (found) break;
          }
          for (let context = node.dependencies?.firstContext; context; context = context.next) {
            if (context.memoizedValue?.userStatus !== undefined) {
              found = hydrateUserStatus(context.memoizedValue.userStatus);
              if (found) break;
            }
          }
          if (node.child) stack.push(node.child);
          if (node.sibling) stack.push(node.sibling);
        }
      }
    } catch (e) {}
    userStatusCache = found;
    return found;
  }


  // userStatus（账户信息）与 workspaceInfo（homeDir/homeDirUri/workspaceUris）挂在
  // #root 深处的 context 上，跟随当前活跃会话；切换会话时 React 重渲染，
  // 触发 MutationObserver 后重读即可拿到新会话的工作区。
  const WORKSPACE_INFO_TTL_MS = 10000;
  let workspaceInfoCache = null;
  let workspaceInfoCheckedAt = 0;

  function hydrateWorkspaceInfo(info) {
    if (!info || typeof info !== 'object') return null;
    const uris = Array.isArray(info.workspaceUris)
      ? info.workspaceUris.filter((uri) => typeof uri === 'string' && uri.trim())
      : [];
    const homeDirUri = typeof info.homeDirUri === 'string' ? info.homeDirUri : '';
    if (!uris.length && !homeDirUri) return null;
    return { homeDirUri, workspaceUris: uris };
  }

  function getWorkspaceInfo() {
    const now = Date.now();
    if (workspaceInfoCache !== null && now - workspaceInfoCheckedAt < WORKSPACE_INFO_TTL_MS) return workspaceInfoCache;
    workspaceInfoCheckedAt = now;
    let found = null;
    try {
      const root = doc?.getElementById?.('root');
      const key = root && Object.keys(root).find((name) => name.startsWith('__reactContainer$') || name.startsWith('__reactFiber$'));
      let start = key ? root[key] : null;
      if (start?.current) start = start.current;
      if (start) {
        const stack = [start];
        const seen = new Set();
        // 实测 workspaceInfo context 在 #root 树的 ~3100 节点深处，1500 深度必 miss。
        for (let guard = 0; stack.length && guard < 8000 && !found; guard += 1) {
          const node = stack.pop();
          if (!node || seen.has(node)) continue;
          seen.add(node);
          if (node.tag === 10 && node.memoizedProps?.value?.workspaceInfo !== undefined) {
            found = hydrateWorkspaceInfo(node.memoizedProps.value.workspaceInfo);
            if (found) break;
          }
          for (let context = node.dependencies?.firstContext; context; context = context.next) {
            if (context.memoizedValue?.workspaceInfo !== undefined) {
              found = hydrateWorkspaceInfo(context.memoizedValue.workspaceInfo);
              if (found) break;
            }
          }
          if (node.child) stack.push(node.child);
          if (node.sibling) stack.push(node.sibling);
        }
      }
    } catch (e) {}
    workspaceInfoCache = found;
    return found;
  }

  // 宿主的状态枚举：2=运行中，3=停止中，4=等待中，9=步骤等待用户/工具。
  const TERMINAL_REASONS = new Set([1, 2, 3, 6, 11]);

  function inspectChildStatus(entry, waiting) {
    if (!entry || typeof entry !== 'object') return null;
    if (entry.killed) return { active: false };
    const status = Number(entry.status || 0);
    const reason =
      entry.executorMetadata?.terminationReason ??
      entry.latestExecutorTerminationReason ??
      entry.terminationReason;
    const active =
      status === 2 ||
      status === 3 ||
      status === 4 ||
      waiting ||
      (status === 1 && !TERMINAL_REASONS.has(reason) && Boolean(entry.notFullyIdle));
    return active || status === 1 || TERMINAL_REASONS.has(reason)
      ? { active, waiting, stopping: status === 3 }
      : null;
  }

  function inspectAgentActivity(state) {
    const steps = state?.trajectorySlice?.stepsInSlice;
    const turnStart = Array.isArray(state?.turns) ? state.turns.at(-1)?.startStepIndex : null;
    const start = Number(state?.trajectorySlice?.stepsSlice?.startIndex || 0);
    const waiting =
      (Array.isArray(state?.waitingSteps) && state.waitingSteps.length > 0) ||
      (Array.isArray(steps) &&
        Number.isInteger(turnStart) &&
        steps.some((step, index) => start + index >= turnStart && step?.status === 9));
    return inspectChildStatus(state, waiting);
  }

  // 与原位编辑共享输入框时，宿主正在跑同一会话就不能回退/重发，否则会撕裂轨迹。
  function isMessageEditBusy(cascadeId, source) {
    if (!cascadeId) return false;
    const roots = [
      source,
      doc?.querySelector?.('[data-testid="agent-input-box"]'),
      doc?.querySelector?.('[data-testid="conversation-view"]')
    ].filter(Boolean);
    const visited = new Set();
    for (const root of roots) {
      if (visited.has(root)) continue;
      visited.add(root);
      for (const value of providersOf(root)) {
        const context = value?.cascadeContext;
        const state = context?.state;
        let resolved = null;
        try {
          resolved = state?.agentStateProvider?.getState?.() || null;
        } catch (e) {}
        const identity =
          resolved?.conversationId ||
          state?.conversationId ||
          context?.cascadeId ||
          value?.conversationId;
        if (identity !== cascadeId) continue;
        if (inspectAgentActivity(resolved || state)?.active) return true;
      }
    }
    try {
      const summary = getStore(source || doc?.body)?.getState?.()?.trajectorySummaries?.summaries?.[cascadeId];
      if (inspectChildStatus(summary)?.active) return true;
    } catch (e) {}
    return false;
  }

  function getComposer(element) {
    const chat = getChatContext(element);
    const holder = chat || findProvider(element, (value) => Boolean(value?.inputBoxRef?.current));
    const box = holder?.inputBoxRef?.current || null;
    let editor = box?.lexicalRef?.current || null;
    if (!editor && typeof holder?.getLexicalEditor === 'function') {
      try {
        editor = holder.getLexicalEditor();
      } catch (e) {}
    }
    const view = element?.closest?.('[data-testid="conversation-view"]') || doc?.querySelector?.('[data-testid="conversation-view"]');
    const inputBox =
      view?.querySelector?.('[data-testid="agent-input-box"]') ||
      box?.getInputCardElement?.()?.closest?.('[data-testid="agent-input-box"]') ||
      null;
    return { chat, holder, box, editor, inputBox, view };
  }

  function snapshotEditorState(editor) {
    const state = editor?.getEditorState?.();
    let json = null;
    try {
      const raw = state?.toJSON?.();
      if (raw && typeof raw === 'object') json = JSON.parse(JSON.stringify(raw));
    } catch (e) {}
    return { state, json };
  }

  function applyEditorSnapshot(editor, snapshot) {
    if (!editor?.setEditorState || !snapshot || typeof snapshot !== 'object') return false;
    const symbols = getSymbols();
    try {
      const json = typeof snapshot.json === 'string' ? snapshot.json : snapshot.json ? JSON.stringify(snapshot.json) : '';
      if (json && typeof symbols.IJ === 'function') {
        const parsed = symbols.IJ(editor, json);
        if (parsed !== undefined && parsed !== null && editor.setEditorState(parsed) !== false) return true;
      }
    } catch (e) {}
    try {
      if (snapshot.state !== undefined && snapshot.state !== null && editor.setEditorState(snapshot.state) !== false) {
        return true;
      }
    } catch (e) {}
    return false;
  }

  function composerCanReadLocalPaths(sourceEl) {
    try {
      return getComposer(sourceEl)?.box?.agentCanReadLocalPaths?.() === true;
    } catch (e) {
      return false;
    }
  }

  function setEditorItems(editor, items) {
    const symbols = getSymbols();
    if (!editor?.setEditorState || typeof symbols.IJ !== 'function' || typeof symbols.LN !== 'function') {
      throw new Error('当前消息不支持编辑');
    }
    const json = symbols.LN(Array.isArray(items) ? items : []);
    editor.setEditorState(symbols.IJ(editor, json));
    return true;
  }

  function extractTextFromJson(json) {
    const collect = (node) => {
      if (!node || typeof node !== 'object') return '';
      if (typeof node.text === 'string') return node.text;
      if (!Array.isArray(node.children)) return '';
      const separator = node.type === 'root' ? '\n' : '';
      return node.children.map(collect).join(separator);
    };
    try {
      return collect(json?.root).trim();
    } catch (e) {
      return '';
    }
  }

  function extractEditorText(editor) {
    try {
      const text = extractTextFromJson(editor?.getEditorState?.().toJSON?.());
      if (text) return text;
    } catch (e) {}
    try {
      const node =
        editor?._rootElement?.querySelector?.('[contenteditable="true"]') ||
        editor?._rootElement;
      return String(node?.innerText ?? node?.textContent ?? '').trim();
    } catch (e) {
      return '';
    }
  }

  function replaceText(items, text) {
    let inserted = false;
    const result = (Array.isArray(items) ? items : []).flatMap((item) => {
      if (item?.chunk?.case !== 'text') return [item];
      if (inserted) return [];
      inserted = true;
      return [{ ...item, chunk: { case: 'text', value: text } }];
    });
    if (!inserted) result.unshift({ chunk: { case: 'text', value: text } });
    return result;
  }

  async function hydrateMedia(media, stepHandler) {
    const hydrated = await Promise.all(
      (media || []).map(async (item) => {
        if (item?.uri && !(item.payload?.case === 'inlineData' && item.payload.value?.length > 0)) {
          const url = stepHandler?.resolveArtifactUrl?.(item.uri);
          if (url && typeof fetch === 'function') {
            try {
              const response = await fetch(url);
              if (response.ok) {
                const value = new Uint8Array(await response.arrayBuffer());
                return { ...item, uri: '', payload: { case: 'inlineData', value } };
              }
            } catch (e) {}
          }
        }
        return item;
      })
    );
    return hydrated.filter(Boolean);
  }

  function nextBranchTitle(sourceTitle, existingTitles = []) {
    const zh = /^zh/i.test(String(win.navigator?.language || doc?.documentElement?.lang || 'en'));
    const fallback = zh ? '分支会话' : 'Fork conversation';
    const base =
      String(sourceTitle || '')
        .trim()
        .replace(/\s*\(\d+\)$/, '')
        .trim() || fallback;
    const taken = new Set((existingTitles || []).map((title) => String(title || '').trim()).filter(Boolean));
    let index = 1;
    while (taken.has(`${base} (${index})`)) index++;
    return `${base} (${index})`;
  }

  function currentConversationId() {
    return String(win.location?.pathname || '').match(/^\/c\/([^/]+)/)?.[1] || '';
  }

  function conversationTitle(conversationId) {
    const store = getStore(doc?.querySelector?.('[data-testid="conversation-list-sidebar"]') || doc?.body);
    const summaries = store?.getState?.()?.trajectorySummaries?.summaries || {};
    const entry = summaries[conversationId];
    let title = String(entry?.annotations?.title || entry?.summary || '').trim();
    if (!title && doc) {
      const link =
        doc.querySelector?.(`a[href="/c/${conversationId}"],a[href^="/c/${conversationId}?"]`) || null;
      title = String(link?.textContent || link?.closest?.('[data-testid="conversation-row-sidebar"]')?.textContent || '')
        .replace(/\s+/g, ' ')
        .trim();
    }
    if (!title) {
      const first = doc?.querySelector?.('[data-testid="user-input-step"] [data-testid="user-message-content"]');
      title = String(first?.innerText || '').replace(/\s+/g, ' ').trim();
    }
    return title;
  }

  async function renameForkedConversation(sourceId, newId, fallbackTitle = '') {
    if (!sourceId || !newId || sourceId === newId) return null;
    const service = getService(doc?.querySelector?.('[data-testid="conversation-list-sidebar"]') || doc?.body);
    if (!service || typeof service.updateConversationAnnotations !== 'function') return null;
    const store = getStore(doc?.querySelector?.('[data-testid="conversation-list-sidebar"]') || doc?.body);
    const map = store?.getState?.()?.trajectorySummaries?.summaries || {};
    const sourceEntry = map[sourceId];
    const domTitles = doc
      ? [...(doc.querySelectorAll?.('a[href^="/c/"]') || [])].map((element) =>
          String(element.textContent || '').replace(/\s+/g, ' ').trim()
        )
      : [];
    const titles = [
      ...Object.values(map).map((entry) => String(entry?.annotations?.title || entry?.summary || '').trim()),
      ...domTitles
    ];
    const sourceTitle =
      String(sourceEntry?.annotations?.title || sourceEntry?.summary || conversationTitle(sourceId) || fallbackTitle)
        .replace(/\s+/g, ' ')
        .trim();
    const title = nextBranchTitle(sourceTitle, titles);
    const symbols = getSymbols();
    const annotations =
      symbols.YF?.ConversationAnnotationsSchema && typeof symbols.Wb === 'function'
        ? symbols.Wb(symbols.YF.ConversationAnnotationsSchema, { title })
        : { title };
    const apply = () => service.updateConversationAnnotations([newId], annotations, true);
    try {
      await apply();
    } catch (e) {}
    if (typeof win.setTimeout === 'function') {
      win.setTimeout(() => {
        void Promise.resolve(apply()).catch(() => {});
      }, 450);
    }
    return title;
  }

  async function forkPoint(conversationId, stepIndex, service) {
    if (!Number.isInteger(stepIndex) || stepIndex < 0) return -1;
    const svc = service || getService(doc?.body);
    if (typeof svc?.getCascadeTrajectory !== 'function') return stepIndex;
    const data = await svc.getCascadeTrajectory({ cascadeId: conversationId });
    const steps = data?.trajectory?.steps || [];
    const next = steps.find((step) => getStepIndex(step?.metadata) > stepIndex && step?.step?.case === 'userInput');
    return next ? getStepIndex(next.metadata) - 1 : -1;
  }

  function isSubagentForkError(error) {
    return /invoked subagents/i.test(String(error?.message || error || ''));
  }

  async function forkViaSideQuestion(conversationId, targetStepIndex, service) {
    if (typeof service?.startCascade !== 'function' || typeof service?.forkConversation !== 'function') {
      throw new Error('当前会话不支持子智能体分支回退');
    }
    const symbols = getSymbols();
    const sqId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 10)}`;
    const baseTrajectoryIdentifier =
      symbols.I?.BaseTrajectoryIdentifierSchema && typeof symbols.Wb === 'function'
        ? symbols.Wb(symbols.I.BaseTrajectoryIdentifierSchema, {
            identifier: { case: 'cascadeId', value: conversationId }
          })
        : { identifier: { case: 'cascadeId', value: conversationId } };
    let started = false;
    try {
      await service.startCascade({
        cascadeId: sqId,
        trajectoryType: 22,
        source: 1,
        baseTrajectoryIdentifier
      });
      started = true;
      return await service.forkConversation({
        sourceCascadeId: sqId,
        forkAtStepIndex: targetStepIndex,
        targetForkWorkspace: 1
      });
    } finally {
      if (started && typeof service.deleteCascadeTrajectory === 'function') {
        try {
          await service.deleteCascadeTrajectory(sqId);
        } catch (e) {}
      }
    }
  }

  async function fork(conversationId, stepIndex = -1, options = {}) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(conversationId || '') || !Number.isInteger(stepIndex) || stepIndex < -1) {
      throw new Error('无效的分支位置');
    }
    const service = options.service || getService(doc?.body);
    if (typeof service?.forkConversation !== 'function') throw new Error('当前页面不支持会话分支');
    const exact = options.exact === true;
    const target = exact ? stepIndex : await forkPoint(conversationId, stepIndex, service);
    let response;
    let promotedViaSideQuestion = false;
    try {
      response = await service.forkConversation({
        sourceCascadeId: conversationId,
        forkAtStepIndex: target,
        targetForkWorkspace: 1
      });
    } catch (error) {
      if (!isSubagentForkError(error) || typeof service.startCascade !== 'function') throw error;
      response = await forkViaSideQuestion(conversationId, target, service);
      promotedViaSideQuestion = true;
    }
    if (!response?.newCascadeId) throw new Error('Antigravity 没有返回新的会话');
    if (options.autoRename !== false) {
      await renameForkedConversation(conversationId, response.newCascadeId, options.sourceTitle || '');
    }
    return {
      conversationId: response.newCascadeId,
      projectId: response.newProjectId || '',
      forkedAtStepIndex: response.forkedAtStepIndex,
      warnings: response.warnings || [],
      promotedViaSideQuestion
    };
  }

  async function navigateToConversation(newId, projectId = '') {
    const router = getRouter(doc?.querySelector?.('[data-testid="conversation-list-sidebar"]') || doc?.body);
    if (typeof router?.navigate === 'function') {
      try {
        await router.navigate({
          to: '/c/$cascadeId',
          params: { cascadeId: newId },
          ...(projectId ? { search: { project: projectId } } : {})
        });
        return;
      } catch (e) {}
    }
    win.location.assign(`/c/${encodeURIComponent(newId)}`);
  }

  // ------------------------------------------------------- composer & files

  function decodeSafePath(value) {
    try {
      return decodeURIComponent(value);
    } catch (e) {
      return value;
    }
  }

  function parseFileUriAnchor(input) {
    const value = String(input || '').trim();
    if (!value) return { uri: '', line: null, column: null };
    const hash = value.indexOf('#');
    if (hash >= 0) {
      const before = value.slice(0, hash);
      const raw = value.slice(hash + 1);
      let fragment = raw;
      try {
        fragment = decodeURIComponent(raw);
      } catch (e) {}
      const match =
        /^L(\d+)(?:(?::?C|:)(\d+))?(?:-L?\d+(?:(?::?C|:)\d+)?)?$/i.exec(fragment) ||
        /^(\d+)(?:-\d+)?$/.exec(fragment);
      if (match) {
        const line = Number(match[1]);
        const column = match[2] ? Number(match[2]) : null;
        return {
          uri: before,
          line: Number.isInteger(line) && line > 0 ? line : null,
          column: Number.isInteger(column) && column > 0 ? column : null
        };
      }
      return { uri: value, line: null, column: null };
    }
    const queryIndex = value.indexOf('?');
    const pathPart = queryIndex >= 0 ? value.slice(0, queryIndex) : value;
    const queryPart = queryIndex >= 0 ? value.slice(queryIndex) : '';
    const slash = Math.max(pathPart.lastIndexOf('/'), pathPart.lastIndexOf('\\'));
    const base = pathPart.slice(slash + 1);
    const match = /^(.*?)(?::|%3a)(\d+)(?:(?::|%3a)(\d+))?(?:-(\d+))?$/i.exec(base);
    if (!match || !match[1]) return { uri: value, line: null, column: null };
    const line = Number(match[2]);
    const column = match[3] ? Number(match[3]) : null;
    if (!(Number.isInteger(line) && line > 0)) return { uri: value, line: null, column: null };
    return {
      uri: `${pathPart.slice(0, slash + 1)}${match[1]}${queryPart}`,
      line,
      column: Number.isInteger(column) && column > 0 ? column : null
    };
  }

  function pathToNativeFileUri(rawPath) {
    const input = String(rawPath || '').trim();
    if (!input) return '';
    if (/^file:\/\//i.test(input)) return normalizeFolderUri(input);
    if (/[\x00-\x1f\x7f]/.test(input)) return '';
    const unc = /^(?:\\\\|\/\/)([^\\/]+)[\\/](.*)$/.exec(input);
    if (unc) {
      const host = encodeURIComponent(unc[1].toLowerCase());
      const segments = unc[2].replace(/\\/g, '/').split('/').filter(Boolean).map(encodeURIComponent);
      return segments.length ? `file://${host}/${segments.join('/')}` : `file://${host}/`;
    }
    const normalized = input.replace(/\\/g, '/');
    const drive = /^([A-Za-z]):(?:\/(.*))?$/.exec(normalized);
    if (drive) {
      const letter = drive[1].toLowerCase();
      const segments = String(drive[2] || '').split('/').filter(Boolean).map(encodeURIComponent);
      return segments.length ? `file:///${letter}%3A/${segments.join('/')}` : `file:///${letter}%3A/`;
    }
    if (normalized.startsWith('/')) {
      const segments = normalized.split('/').filter(Boolean).map(encodeURIComponent);
      return segments.length ? `file:///${segments.join('/')}` : 'file:///';
    }
    return '';
  }

  function normalizeFolderUri(uri) {
    const parsed = parseFileUriAnchor(uri);
    if (!/^file:\/\//i.test(parsed.uri)) return pathToNativeFileUri(parsed.uri);
    let url;
    try {
      url = new URL(parsed.uri);
    } catch (e) {
      return '';
    }
    if (url.protocol !== 'file:') return '';
    const host = (url.hostname || '').toLowerCase();
    if (host && host !== 'localhost') return '';
    const pathname = decodeSafePath(url.pathname || '/');
    const segments = pathname.split('/').filter(Boolean);
    if (!segments.length) return host ? `file://${encodeURIComponent(host)}/` : 'file:///';
    if (/^[A-Za-z]:$/.test(segments[0])) {
      const letter = segments[0][0].toLowerCase();
      const rest = segments.slice(1).map(encodeURIComponent);
      return rest.length ? `file:///${letter}%3A/${rest.join('/')}` : `file:///${letter}%3A/`;
    }
    return `file://${host ? encodeURIComponent(host) : ''}/${segments.map(encodeURIComponent).join('/')}`;
  }

  function localPathToFileUri(rawPath) {
    const input = String(rawPath || '').trim();
    if (!input || /[\x00-\x1f\x7f]/.test(input)) return '';
    if (/^file:\/\//i.test(input)) return normalizeFolderUri(input);
    return pathToNativeFileUri(input);
  }

  function fileUriSegments(uri) {
    const normalized = normalizeFolderUri(uri);
    if (!normalized) return [];
    try {
      return decodeSafePath(new URL(normalized).pathname || '')
        .split('/')
        .filter(Boolean);
    } catch (e) {
      return [];
    }
  }

  function folderBaseName(uri) {
    const segments = fileUriSegments(uri);
    if (!segments.length) return 'workspace';
    const last = segments[segments.length - 1];
    if (segments.length === 1 && /^[A-Za-z]:$/.test(last)) return last[0].toUpperCase();
    return last || 'workspace';
  }

  function uniqueProjectName(uri, existingProjects = []) {
    const taken = new Set(
      (existingProjects || [])
        .map((entry) => String(entry?.project?.name || entry?.name || '').trim().toLowerCase())
        .filter(Boolean)
    );
    const base = folderBaseName(uri) || 'workspace';
    if (!taken.has(base.toLowerCase())) return base;
    const segments = fileUriSegments(uri).filter((segment, index) => !(index === 0 && /^[A-Za-z]:$/.test(segment)));
    for (let index = segments.length - 2; index >= 0; index--) {
      const candidate = segments.slice(index).join('/');
      if (candidate && !taken.has(candidate.toLowerCase())) return candidate;
    }
    let suffix = 2;
    while (taken.has(`${base} (${suffix})`.toLowerCase())) suffix++;
    return `${base} (${suffix})`;
  }

  function resourceFolderUri(resource) {
    if (!resource) return '';
    if (resource.type?.case === 'folderUri') return resource.type.value || '';
    if (resource.type?.case === 'gitFolder') return resource.type.value?.folderUri || '';
    return resource.folderUri || resource.uri || '';
  }

  function findExistingLocalProject(uri, existingProjects = []) {
    const target = normalizeFolderUri(uri);
    if (!target) return null;
    let archivedMatch = null;
    for (const entry of existingProjects || []) {
      const project = entry?.project;
      if (!project) continue;
      if (project.backendType === 2 || project.backendType === 3 || entry?.isCloud) continue;
      const resources = project.projectResources?.resources;
      if (!Array.isArray(resources) || resources.length !== 1) continue;
      if (normalizeFolderUri(resourceFolderUri(resources[0])) !== target) continue;
      if (!project.archived) return entry;
      if (!archivedMatch) archivedMatch = entry;
    }
    return archivedMatch;
  }

  function mergePinnedProjectIds(existingRaw, projectIds = []) {
    let parsed = [];
    if (Array.isArray(existingRaw)) {
      parsed = existingRaw;
    } else if (typeof existingRaw === 'string' && existingRaw.trim()) {
      try {
        const value = JSON.parse(existingRaw);
        if (Array.isArray(value)) parsed = value;
      } catch (e) {}
    }
    const current = [];
    const seen = new Set();
    for (const id of parsed) {
      if (typeof id !== 'string' || !id || seen.has(id)) continue;
      seen.add(id);
      current.push(id);
    }
    const prepend = [];
    for (const id of projectIds || []) {
      if (typeof id !== 'string' || !id || seen.has(id)) continue;
      seen.add(id);
      prepend.push(id);
    }
    return prepend.length
      ? { next: [...prepend, ...current], changed: true }
      : { next: current, changed: false };
  }

  function allowsPlainText(map) {
    if (!map || typeof map !== 'object') return true;
    if (typeof map.get === 'function') return map.get('text/plain') !== false;
    if (Object.prototype.hasOwnProperty.call(map, 'text/plain')) return map['text/plain'] !== false;
    return true;
  }

  function composerSupportsTextAttach(sourceEl) {
    const target = getComposer(sourceEl);
    if (!target?.box || typeof target.box.attachFiles !== 'function') return false;
    if (!allowsPlainText(target.box.supportedMimeTypes)) return false;
    try {
      for (const value of providersOf(sourceEl || doc?.body)) {
        const model = value?.cascadeContext?.state?.selectedModel;
        if (model?.supportedMimeTypes && !allowsPlainText(model.supportedMimeTypes)) return false;
        if (value?.supportedMimeTypes && !allowsPlainText(value.supportedMimeTypes)) return false;
      }
    } catch (e) {}
    return true;
  }

  function canAttachMention(sourceEl) {
    const target = getComposer(sourceEl);
    const symbols = getSymbols();
    return Boolean(
      target?.editor &&
        (typeof symbols.MUa === 'function' ||
          (typeof symbols.Gy === 'function' && typeof symbols.Shd === 'function'))
    );
  }

  async function attachFileToComposer(fileInfo, sourceEl) {
    if (!fileInfo || typeof fileInfo !== 'object') throw new Error('文件信息无效');
    const target = getComposer(sourceEl);
    if (!target || (!target.box && !target.editor)) throw new Error('未找到可用的会话输入框');
    const { box, editor } = target;
    if (fileInfo.mode === 'media' && typeof box?.attachFiles === 'function' && typeof File === 'function') {
      let file = fileInfo.file && typeof fileInfo.file === 'object' && typeof fileInfo.file.size === 'number'
        ? fileInfo.file
        : null;
      if (!file && fileInfo.base64) {
        const raw = atob(fileInfo.base64);
        const bytes = new Uint8Array(raw.length);
        for (let index = 0; index < raw.length; index++) bytes[index] = raw.charCodeAt(index);
        file = new File([bytes], fileInfo.name || 'attachment', {
          type: fileInfo.mimeType || 'application/octet-stream'
        });
      }
      if (file) {
        await box.attachFiles([file]);
        editor?.focus?.();
        box.getInputCardElement?.()?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
        return { ok: true, mode: 'media', name: fileInfo.name || file.name || '' };
      }
    }
    const uri = String(fileInfo.uri || '').trim();
    const isDirectory = Boolean(fileInfo.isDirectory || fileInfo.kind === 'directory');
    const symbols = getSymbols();
    if (editor && uri) {
      if (isDirectory && typeof symbols.Gy === 'function' && typeof symbols.Shd === 'function') {
        symbols.Gy(editor, symbols.Shd('directory', uri));
        editor.focus?.();
        box?.getInputCardElement?.()?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
        return { ok: true, mode: 'mention', kind: 'directory', name: fileInfo.name || '' };
      }
      if (!isDirectory && typeof symbols.MUa === 'function') {
        symbols.MUa(editor, uri);
        editor.focus?.();
        box?.getInputCardElement?.()?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
        return { ok: true, mode: 'mention', kind: 'file', name: fileInfo.name || '' };
      }
      if (typeof symbols.Gy === 'function' && typeof symbols.Shd === 'function') {
        symbols.Gy(editor, symbols.Shd(isDirectory ? 'directory' : 'file', uri));
        editor.focus?.();
        box?.getInputCardElement?.()?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
        return { ok: true, mode: 'mention', kind: isDirectory ? 'directory' : 'file', name: fileInfo.name || '' };
      }
    }
    throw new Error('当前输入框暂不支持直接引用该文件');
  }

  function getProjectService(element) {
    const holder = findProvider(element, (value) => Boolean(value?.core?.projectManagementService));
    return holder?.core?.projectManagementService || null;
  }

  function getStorageService(element) {
    const holder = findProvider(element, (value) => Boolean(value?.core?.storageService));
    return holder?.core?.storageService || null;
  }

  function pinProjectsInSidebar(projectIds = []) {
    const ids = Array.isArray(projectIds) ? projectIds.filter((id) => typeof id === 'string' && id) : [];
    if (!ids.length) return false;
    const storage = getStorageService(doc?.querySelector?.('[data-testid="conversation-list-sidebar"]') || doc?.body);
    if (!storage || typeof storage.store !== 'function') return false;
    let raw;
    try {
      raw = typeof storage.get === 'function' ? storage.get('pinnedProjectIds') : undefined;
    } catch (e) {}
    const merged = mergePinnedProjectIds(raw, ids);
    if (!merged.changed) return true;
    try {
      storage.store('pinnedProjectIds', JSON.stringify(merged.next));
      return true;
    } catch (e) {
      return false;
    }
  }

  function generateId() {
    try {
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    } catch (e) {}
    return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 10)}`;
  }

  async function navigateToProject(projectId) {
    if (!projectId) return;
    const router = getRouter(doc?.querySelector?.('[data-testid="conversation-list-sidebar"]') || doc?.body);
    if (typeof router?.navigate === 'function') {
      try {
        await router.navigate({
          to: '/',
          search: (previous) => {
            const next = { ...(previous && typeof previous === 'object' ? previous : {}) };
            delete next.cascadeId;
            delete next.focused;
            delete next.tab;
            delete next.q;
            delete next.ws;
            next.project = projectId;
            return next;
          }
        });
        return;
      } catch (e) {}
    }
    win.location.assign(`/?project=${encodeURIComponent(projectId)}`);
  }

  async function createProjectsFromDroppedEntries(entries = [], { pin = false } = {}) {
    const source = doc?.querySelector?.('[data-testid="conversation-list-sidebar"]') || doc?.body;
    const projects = getProjectService(source);
    if (!projects || typeof projects.createProject !== 'function') {
      throw new Error('Antigravity 项目服务不可用');
    }
    const service = getService(source);
    const statUri =
      typeof service?.statUri === 'function'
        ? (uri) => service.statUri({ uri })
        : typeof projects.lsClient?.statUri === 'function'
          ? (uri) => projects.lsClient.statUri({ uri })
          : null;
    const knownProjects = [...(projects.projectsStateProvider?.getState?.() || [])];
    const created = [];
    const existingMatches = [];
    let skippedFiles = 0;

    for (const entry of entries || []) {
      const rawPath = String(entry?.path || '');
      if (!rawPath) continue;
      const uri = localPathToFileUri(rawPath);
      if (!uri) continue;
      if (entry.entryIsFile === true) {
        skippedFiles++;
        continue;
      }

      let isDirectory = false;
      if (statUri) {
        const stat = await statUri(uri).catch(() => null);
        if (stat?.fileType === 2) isDirectory = true;
        else if (stat?.fileType === 3 && typeof projects.resolveFolderOrThrow === 'function') {
          isDirectory = await projects.resolveFolderOrThrow(uri).then(() => true, () => false);
        }
      } else if (typeof projects.statFolder === 'function') {
        isDirectory = Boolean(await projects.statFolder(uri).catch(() => false));
      }
      if (!isDirectory) {
        skippedFiles++;
        continue;
      }

      const existing = findExistingLocalProject(uri, knownProjects);
      if (existing?.project?.id) {
        if (existing.project.archived && typeof projects.updateProject === 'function') {
          const restored = Object.assign(Object.create(Object.getPrototypeOf(existing.project)), existing.project, {
            archived: false
          });
          await projects.updateProject(restored);
        }
        existingMatches.push({
          id: existing.project.id,
          name: existing.project.name || folderBaseName(uri),
          uri
        });
        continue;
      }

      const resolved = typeof projects.resolveFolder === 'function'
        ? await projects.resolveFolder(uri).catch(() => ({ type: 0, uri }))
        : { type: 0, uri };
      let resource;
      if (resolved?.type === 1) {
        let defaultBranch = '';
        if (typeof projects.getRepoInfos === 'function') {
          try {
            const repos = await projects.getRepoInfos([uri]);
            const branches = Array.isArray(repos?.[0]?.branches)
              ? repos[0].branches.map((branch) => branch?.name).filter(Boolean)
              : [];
            defaultBranch = branches.includes('main') ? 'main' : branches.includes('master') ? 'master' : '';
          } catch (e) {}
        }
        resource = { type: { case: 'gitFolder', value: { folderUri: uri, defaultBranch } } };
      } else {
        resource = { type: { case: 'folderUri', value: uri } };
      }

      const id = generateId();
      const name = uniqueProjectName(uri, knownProjects);
      const symbols = getSymbols();
      const project =
        typeof symbols.createProjectMsg === 'function'
          ? symbols.createProjectMsg(name, id, [resource], false)
          : {
              id,
              name,
              projectResources: { resources: [resource] },
              isWorkspaceOnly: false,
              settings: { fileAccessPolicy: 0, internetPolicy: 0, autoExecutionPolicy: 0 }
            };

      await projects.createProject(project);
      if (!projects.projectsStateProvider?.getState?.()?.some((item) => item?.project?.id === id)) {
        projects.addPlaceholderProject?.(project);
      }
      try {
        getStorageService(source)?.store?.('lastCreatedProjectId', id);
      } catch (e) {}
      knownProjects.push({ project });
      created.push({ id, name, uri });
    }

    const target = created.at(-1) || existingMatches.at(-1) || null;
    const affectedIds = [...created, ...existingMatches].map((item) => item.id).filter(Boolean);
    const pinned = pin && affectedIds.length ? pinProjectsInSidebar(affectedIds) : false;
    if (target?.id) await navigateToProject(target.id);
    return { created, existing: existingMatches, skippedFiles, pinned, target };
  }

  function fiberOfElement(element) {
    if (!element) return null;
    const key = Object.keys(element).find((name) => name.startsWith('__reactFiber$'));
    return key ? element[key] : null;
  }

  function headerButtonFromMatch(element) {
    if (!element) return null;
    if (element.getAttribute?.('data-testid') === 'project-header-container') {
      return element.querySelector?.('[data-testid="project-header"]') || element;
    }
    return element;
  }

  function findProjectHeaderElement({ id = '', name = '' } = {}) {
    const scope = doc?.querySelector?.('[data-testid="conversation-list-sidebar"]') || doc;
    if (!scope) return null;
    const targetId = String(id || '').trim();
    const targetName = String(name || '').trim();
    if (targetId) {
      const candidates = scope.querySelectorAll?.(
        '[data-testid="project-header-container"], [data-testid="project-header"]'
      ) || [];
      for (const element of candidates) {
        for (let node = fiberOfElement(element), hop = 0; node && hop < 10; node = node.return, hop++) {
          const props = node.memoizedProps;
          if (!props || typeof props !== 'object') continue;
          if (
            props.projectId === targetId ||
            props.brandedProjectId === targetId ||
            props.project?.id === targetId ||
            props.item?.id === targetId
          ) {
            return headerButtonFromMatch(element);
          }
        }
      }
    }
    if (targetName) {
      const buttons = scope.querySelectorAll?.('[data-testid="project-header"]') || [];
      for (const button of buttons) {
        const label = button.getAttribute?.('data-project-label') ?? button.dataset?.projectLabel ?? '';
        if (label === targetName) return button;
        if (!label && String(button.textContent || '').trim() === targetName) return button;
      }
    }
    return null;
  }

  function highlightProjects(targets = [], { durationMs = 2400, maxWaitMs = 3000, pollMs = 120 } = {}) {
    const valid = (Array.isArray(targets) ? targets : []).filter((item) => item && (item.id || item.name));
    if (!valid.length) return () => {};
    const primary = valid[valid.length - 1];
    const startedAt = Date.now();
    const highlighted = [];
    let timer = null;
    let stopped = false;
    const clear = () => {
      for (const element of highlighted) element?.removeAttribute?.('data-ag-it-project-highlight');
      highlighted.length = 0;
    };
    const cancel = () => {
      stopped = true;
      if (timer) {
        win.clearTimeout(timer);
        timer = null;
      }
      clear();
    };
    const apply = (element) => {
      if (!element || highlighted.includes(element)) return;
      element.setAttribute?.('data-ag-it-project-highlight', 'true');
      highlighted.push(element);
    };
    const attempt = () => {
      timer = null;
      if (stopped) return;
      const primaryElement = findProjectHeaderElement(primary);
      if (primaryElement) {
        try {
          primaryElement.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
        } catch (e) {}
        apply(primaryElement);
        for (const target of valid) apply(findProjectHeaderElement(target));
        timer = win.setTimeout(cancel, durationMs);
        return;
      }
      if (Date.now() - startedAt < maxWaitMs) {
        timer = win.setTimeout(attempt, pollMs);
      } else {
        cancel();
      }
    };
    attempt();
    return cancel;
  }

  function fileTreeEntry(element) {
    const row = element?.closest?.('[role="treeitem"]');
    if (!row) return null;
    for (let node = fiberOfElement(row), depth = 0; node && depth < 6; node = node.return, depth++) {
      const entry = node.memoizedProps?.entry;
      if (entry && typeof entry.uri === 'string' && entry.uri.startsWith('file://')) {
        return { uri: entry.uri, isDirectory: entry.fileType === 2 };
      }
    }
    const icon = row.querySelector?.('[data-testid="file-tree-node-icon"]');
    if (icon) {
      for (let node = fiberOfElement(icon)?.child, depth = 0; node && depth < 6; node = node.child, depth++) {
        const props = node.memoizedProps;
        if (props && typeof props.uri === 'string' && props.uri.startsWith('file://')) {
          return { uri: props.uri, isDirectory: Boolean(props.isDirectory) };
        }
      }
    }
    return null;
  }

  function getComposerCascadeId(element) {
    for (let node = fiberOfElement(element); node; node = node.return) {
      const props = node.memoizedProps;
      const id =
        props?.conversationId ||
        props?.effectiveCascadeId ||
        props?.cascadeId ||
        props?.value?.cascadeId ||
        props?.value?.cascadeContext?.cascadeId ||
        props?.value?.cascadeContext?.state?.conversationId;
      if (typeof id === 'string' && id) return id;
    }
    return '';
  }

  const api = {
    resolveSymbols,
    getSymbols,
    providersOf,
    findProvider,
    getUserMessage,
    getStepIndex,
    getChatContext,
    getService,
    getRouter,
    getStore,
    getUserStatus,
    getWorkspaceInfo,
    getComposer,
    isMessageEditBusy,
    inspectChildStatus,
    snapshotEditorState,
    applyEditorSnapshot,
    setEditorItems,
    extractTextFromJson,
    extractEditorText,
    replaceText,
    hydrateMedia,
    nextBranchTitle,
    currentConversationId,
    conversationTitle,
    renameForkedConversation,
    forkPoint,
    fork,
    navigateToConversation,
    parseFileUriAnchor,
    normalizeFolderUri,
    localPathToFileUri,
    folderBaseName,
    uniqueProjectName,
    findExistingLocalProject,
    mergePinnedProjectIds,
    composerSupportsTextAttach,
    composerCanReadLocalPaths,
    canAttachMention,
    attachFileToComposer,
    getProjectService,
    getStorageService,
    pinProjectsInSidebar,
    createProjectsFromDroppedEntries,
    navigateToProject,
    findProjectHeaderElement,
    highlightProjects,
    fileTreeEntry,
    getComposerCascadeId
  };

  win.__agForestNativeBridge = api;
  if (ctx && ctx.__agForestPowerToolsExposeForTest) ctx.__agForestNativeBridgeExports = api;
})(typeof ctx !== 'undefined' ? ctx : undefined);
