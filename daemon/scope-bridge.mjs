/**
 * Antigravity 2.39.0+ 把界面组件打包进 Closure-IIFE，原先的全局压缩符号全部移入
 * 闭包内部，globalThis 枚举解析完全失效。这里通过锚点函数的 [[Scopes]] 内部属性
 * 把闭包作用域导出到 globalThis.__agyScopeExports，供 skin/native-bridge.js 解析。
 *
 * 移植自 WhiteBr1ck/agy-powertools lib/native-scope-bridge.mjs（MIT License）的
 * exportScopeViaScopesFallback；上游的断点 + evaluateOnCallFrame 快路径依赖
 * bundle 声明名发现（declaredNames），本项目不解析 bundle，故只移植该回退路径。
 */

// 锚点优先取 TanStack Router 的全局 createFileRoute（2.39.0 实测存在），
// 再退到 React 根容器 fiber 的 elementType——两者都在闭包 IIFE 内，能读出 [[Scopes]]。
const ANCHOR_EXPRESSION = `(() => {
  if (typeof globalThis.createFileRoute === 'function') return globalThis.createFileRoute;
  if (typeof globalThis.createLazyFileRoute === 'function') return globalThis.createLazyFileRoute;
  const router = globalThis.__TSR_ROUTER__;
  if (typeof router?.options?.routeTree?.options?.component === 'function') {
    return router.options.routeTree.options.component;
  }
  const root = typeof document !== 'undefined' ? document.getElementById('root') : null;
  if (root) {
    const key = Object.keys(root).find(
      (key) => key.startsWith('__reactContainer$') || key.startsWith('__reactFiber$')
    );
    let node = key ? root[key]?.current || root[key] : null;
    for (let i = 0; i < 64 && node; i += 1) {
      if (typeof node.elementType === 'function') return node.elementType;
      node = node.child || node.sibling;
    }
  }
  return null;
})()`;

const IDENT_RE = /^[A-Za-z_$][\w$]*$/;
// 不可导出的宿主对象子类型：我们的解析只按函数特征与 schema 属性匹配，其余无意义。
const SKIP_OBJECT_SUBTYPES = new Set([
  'null',
  'node',
  'array',
  'regexp',
  'date',
  'map',
  'set',
  'weakmap',
  'weakset',
  'error',
  'proxy',
  'promise',
  'typedarray',
  'arraybuffer',
  'dataview',
  'webassemblymemory',
  'wasmvalue'
]);
const CHUNK_SIZE = 500;

function isExportable(value) {
  if (!value || !value.objectId) return false;
  if (value.type === 'function') return true;
  return value.type === 'object' && !SKIP_OBJECT_SUBTYPES.has(value.subtype || '');
}

/**
 * 把闭包作用域导出到页面 globalThis.__agyScopeExports。
 * client 需提供 send(method, params, timeoutMs)，与 daemon 的 CdpSession 一致。
 * 返回 { ok, exported, scopes, reason }。
 */
export async function exportClosedBundleScope(client, { chunkSize = CHUNK_SIZE } = {}) {
  if (!client || typeof client.send !== 'function') {
    return { ok: false, exported: 0, reason: 'client_unavailable' };
  }
  const objectGroup = `__agy_scope_export_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const send = (method, params) => client.send(method, params, 30000);
  try {
    const anchor = await send('Runtime.evaluate', {
      expression: ANCHOR_EXPRESSION,
      returnByValue: false,
      silent: true,
      objectGroup
    });
    const anchorId = anchor?.result?.objectId;
    if (!anchorId) return { ok: false, exported: 0, reason: 'anchor_missing' };

    // 函数的 [[Scopes]] 内部属性按 CDP 约定通过 internalProperties 暴露。
    const anchorProps = await send('Runtime.getProperties', {
      objectId: anchorId,
      ownProperties: false,
      generatePreview: false
    });
    const scopesId = anchorProps?.internalProperties?.find((p) => p.name === '[[Scopes]]')?.value?.objectId;
    if (!scopesId) return { ok: false, exported: 0, reason: 'scopes_missing' };

    const scopesList = await send('Runtime.getProperties', {
      objectId: scopesId,
      ownProperties: true,
      generatePreview: false
    });
    // 只取 Closure 链路；Global/Script 链路上的符号本就可通过 globalThis 枚举拿到。
    const closureScopes = (scopesList?.result || []).filter(
      (entry) =>
        entry?.value?.objectId &&
        (entry.value.subtype === 'internal#scope' || entry.value.type === 'object') &&
        typeof entry.value.description === 'string' &&
        entry.value.description.startsWith('Closure')
    );
    if (!closureScopes.length) return { ok: false, exported: 0, reason: 'closure_scope_missing' };

    const seen = new Set();
    const exportable = [];
    for (const scope of closureScopes) {
      const vars = await send('Runtime.getProperties', {
        objectId: scope.value.objectId,
        ownProperties: true,
        generatePreview: false
      });
      for (const prop of vars?.result || []) {
        const name = prop?.name;
        if (!name || seen.has(name) || name.startsWith('__agy') || !IDENT_RE.test(name)) continue;
        if (!isExportable(prop.value)) continue;
        seen.add(name);
        exportable.push({ name, objectId: prop.value.objectId });
      }
    }
    if (!exportable.length) return { ok: false, exported: 0, reason: 'empty_scope' };

    const target = await send('Runtime.evaluate', {
      expression: '(globalThis.__agyScopeExports = Object.create(null))',
      returnByValue: false,
      silent: true,
      objectGroup
    });
    const targetId = target?.result?.objectId;
    if (!targetId) return { ok: false, exported: 0, reason: 'target_missing' };

    // objectId 只能在持有它的连接上转发，分块拷入页面 bag 后即可释放 objectGroup。
    for (let i = 0; i < exportable.length; i += chunkSize) {
      const slice = exportable.slice(i, i + chunkSize);
      const namesJson = JSON.stringify(slice.map((item) => item.name));
      await send('Runtime.callFunctionOn', {
        objectId: targetId,
        functionDeclaration: `function(){var n=${namesJson};for(var i=0;i<n.length;i++)this[n[i]]=arguments[i];}`,
        arguments: slice.map((item) => ({ objectId: item.objectId })),
        silent: true
      });
    }
    return { ok: true, exported: exportable.length, scopes: closureScopes.length };
  } finally {
    await client.send('Runtime.releaseObjectGroup', { objectGroup }).catch(() => {});
  }
}
