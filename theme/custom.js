/**
 * antigravity-codex-theme · User Custom Runtime Hook (Hot-Reloaded)
 *
 * Executed inside the workbench window with `(ctx, themeCtx)` whenever
 * `user/custom.js` changes or Antigravity reloads.
 *
 * Available on `ctx`:
 *   - ctx.version           Current bundle build version
 *   - ctx.preset            Active light/dark preset ('codex-pure-white' | 'codex-dark')
 *   - ctx.telemetryLayout   'compact' | 'detailed'
 *   - ctx.dict              Mutable WeakMap i18n dictionary
 *   - ctx.metrics           Latest parsed session telemetry payload
 *   - ctx.onCleanup(fn)     Register teardown callback before hot-reload
 */

/* ---------------------------------------------------------------------------
 * 皮肤控制器（meadow / forest-night）
 * 与 core 的 data-ag-preset 解耦：core 升级丢失自定义预设后，本脚本仍生效。
 * localStorage（ag-skin-light / ag-skin-dark）是唯一真相源，config.json 仅作首次回填。
 * ------------------------------------------------------------------------- */
(function () {
  const LS_LIGHT = 'ag-skin-light';
  const LS_DARK = 'ag-skin-dark';
  const LIGHT = ['codex-pure-white', 'meadow'];
  const DARK = ['codex-dark', 'forest-night'];
  // Antigravity 的页面 origin 随启动端口变化，localStorage 可能被清空；
  // 这两个常量是真正的默认值（改这里即可换开机默认皮肤）。
  const DEFAULT_LIGHT = 'meadow';
  const DEFAULT_DARK = 'forest-night';
  const html = document.documentElement;

  const read = (k) => {
    try { return localStorage.getItem(k) || ''; } catch (e) { return ''; }
  };
  const save = (k, v) => {
    try { localStorage.setItem(k, v); } catch (e) {}
  };

  let light = LIGHT.indexOf(read(LS_LIGHT)) >= 0 ? read(LS_LIGHT) : DEFAULT_LIGHT;
  let dark = DARK.indexOf(read(LS_DARK)) >= 0 ? read(LS_DARK) : DEFAULT_DARK;
  save(LS_LIGHT, light);
  save(LS_DARK, dark);

  // core 的 syncThemePreset 会写 data-ag-theme-mode，优先采信；缺失时回退宿主 class / colorScheme
  const isDark = () => {
    const mode = html.getAttribute('data-ag-theme-mode');
    if (mode === 'dark') return true;
    if (mode === 'light') return false;
    const b = document.body;
    if (b) {
      if (b.classList.contains('dark') || b.classList.contains('theme-dark') || b.classList.contains('dark-theme')) return true;
      if (b.classList.contains('theme-light') || b.classList.contains('light-theme')) return false;
    }
    return !!(html.style && html.style.colorScheme === 'dark');
  };

  // 上游字体层接管后，清空 core 注入的自定义字体：config 的 ui/chat 字体栈特异性高于上游
  // 正文 serif 规则，不清空会盖掉对话排版。（设置面板的字体选项在此方案下不再生效）
  const dropUserFonts = () => {
    const el = document.getElementById('ag-user-fonts');
    if (el && el.textContent) el.textContent = '';
  };
  dropUserFonts();
  let headObserver = null;
  if (document.head) {
    headObserver = new MutationObserver(dropUserFonts);
    headObserver.observe(document.head, { childList: true, subtree: true, characterData: true });
  }

  let lastKey = '';
  let titleBarTimer = 0;
  // 窗口右上角的最小化/最大化/关闭按钮由 Electron titleBarOverlay 绘制，
  // core 只在 preset/mode 变化时重算，皮肤切换它也保持旧色（如 Codex 纯白的 #F9F9F9），
  // 与皮肤标题栏割裂。这里取皮肤自己的 --ag-titlebar-bg；custom.css 可能晚于本脚本注入，
  // 首帧读不到变量时用各皮肤的固定值兜底，并在 apply 后补一次延迟同步。
  function syncTitleBar() {
    try {
      const native = window.electronNative;
      if (!native || typeof native.setTitleBarOverlay !== 'function') return;
      const darkMode = isDark();
      const skin = darkMode ? dark : light;
      const cs = getComputedStyle(document.documentElement);
      const fallback = darkMode
        ? (skin === 'forest-night' ? '#1D4033' : '#131313')
        : (skin === 'meadow' ? '#EBF0EA' : '#F9F9F9');
      const color = cs.getPropertyValue('--ag-titlebar-bg').trim() || fallback;
      const symbolColor = cs.getPropertyValue('--foreground').trim() || (darkMode ? '#EAF3EF' : '#141614');
      native.setTitleBarOverlay({ color, symbolColor, height: 30 });
    } catch (e) {}
  }

  function apply() {
    const darkMode = isDark();
    const skin = darkMode ? dark : light;
    const key = skin + '|' + (darkMode ? 'dark' : 'light');
    if (key === lastKey) return;
    lastKey = key;
    html.setAttribute('data-ag-skin', skin);
    html.setAttribute('data-ag-skin-mode', darkMode ? 'dark' : 'light');
    syncTitleBar();
    if (titleBarTimer) clearTimeout(titleBarTimer);
    titleBarTimer = setTimeout(syncTitleBar, 400);
  }

  const observer = new MutationObserver(() => apply());
  observer.observe(html, { attributes: true, attributeFilter: ['data-ag-theme-mode', 'class', 'style'] });
  let bodyWatch = null;
  if (document.body) {
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  } else {
    let tries = 0;
    bodyWatch = setInterval(() => {
      if (document.body || ++tries > 40) {
        clearInterval(bodyWatch);
        bodyWatch = null;
        if (document.body) observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
        apply();
      }
    }, 250);
  }

  const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  if (mq && mq.addEventListener) mq.addEventListener('change', apply);

  // ---- 外观设置：注入 Codex 主题面板 ----
  // 面板由 core 渲染，升级覆盖 core 后原分组会消失；这里在 #ag-settings-pane 的
  // .ag-s-sections 里补一个「外观」分组，节点自带，重建后自动补回。
  const SKIN_LABELS = { 'codex-pure-white': 'Codex 纯白', meadow: '草墨石砚', 'codex-dark': 'Codex 炭灰', 'forest-night': '幽林深色' };
  let skinInjectQueued = false;
  let paneObserver = null;
  let observedPane = null;

  function skinRowHtml(kind, label, desc, values, current) {
    const buttons = values
      .map((value) =>
        '<button type="button" class="ag-s-seg-btn" data-skin-kind="' + kind + '" data-skin-val="' + value +
        '" aria-pressed="' + (value === current ? 'true' : 'false') + '">' + (SKIN_LABELS[value] || value) + '</button>')
      .join('');
    return '<div class="ag-s-row"><div class="ag-s-row-main">' +
      '<div class="ag-s-row-info"><div class="ag-s-row-label">' + label + '</div>' +
      '<div class="ag-s-row-desc">' + desc + '</div></div>' +
      '<div class="ag-s-seg" role="group" aria-label="' + label + '">' + buttons + '</div>' +
      '</div></div>';
  }

  function skinSectionHtml() {
    const cur = window.__agSkin ? window.__agSkin.get() : { light, dark };
    return '<div class="ag-s-section-head"><span class="ag-s-section-title">外观</span></div>' +
      '<div class="ag-s-card">' +
      skinRowHtml('light', '日间皮肤', '明亮模式下的界面配色', LIGHT, cur.light) +
      skinRowHtml('dark', '夜间皮肤', '深色模式下的界面配色', DARK, cur.dark) +
      '</div>';
  }

  function injectSkinSection() {
    skinInjectQueued = false;
    const pane = document.getElementById('ag-settings-pane');
    if (!pane) return;
    const sections = pane.querySelector('.ag-s-sections');
    if (!sections) return;
    let sec = sections.querySelector('#ag-s-skin-section');
    if (!sec) {
      sec = document.createElement('div');
      sec.id = 'ag-s-skin-section';
      const first = sections.firstElementChild;
      sections.insertBefore(sec, first && first.nextElementSibling ? first.nextElementSibling : null);
      sec.innerHTML = skinSectionHtml();
      return;
    }
    // 面板重建后 core 不会碰这个节点，只在初次插入时渲染一次
  }

  function scheduleInject() {
    if (skinInjectQueued) return;
    skinInjectQueued = true;
    if (window.requestAnimationFrame) window.requestAnimationFrame(injectSkinSection);
    else setTimeout(injectSkinSection, 16);
  }

  function onSkinClick(e) {
    const btn = e.target && e.target.closest ? e.target.closest('[data-skin-kind]') : null;
    if (!btn || !window.__agSkin) return;
    const kind = btn.getAttribute('data-skin-kind');
    const value = btn.getAttribute('data-skin-val');
    if (!window.__agSkin.set(kind, value)) return;
    const group = btn.parentElement;
    if (!group) return;
    for (const b of group.querySelectorAll('[data-skin-kind]')) {
      b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
    }
  }

  function attachPaneObserver() {
    const pane = document.getElementById('ag-settings-pane');
    if (!pane) return false;
    if (observedPane !== pane) {
      if (paneObserver) paneObserver.disconnect();
      paneObserver = new MutationObserver(scheduleInject);
      paneObserver.observe(pane, { childList: true, subtree: true });
      observedPane = pane;
    }
    return true;
  }

  if (document.body) {
    const rootObserver = new MutationObserver(() => {
      if (!document.getElementById('ag-settings-pane')) return;
      attachPaneObserver();
      scheduleInject();
    });
    rootObserver.observe(document.body, { childList: true, subtree: true });
  }

  document.addEventListener('click', onSkinClick);

  /* 概览面板的「自定义显示模块」菜单由 base-ui 传送到 body 上，CSS 祖先选择器够不到，
     无法和全站其它下拉区分；只能在它被触发时打标，供 custom.css 7.7 节取侧栏色。 */
  function tagOverviewMenu(e) {
    const t = e.target;
    if (!t || !t.closest || !t.closest('[data-testid="overview-panel-customize-trigger"]')) return;
    // base-ui 在事件处理后的下一帧才把菜单挂到 portal，等两帧再找
    const mark = () => {
      for (const m of document.querySelectorAll('[role="menu"][data-open]')) {
        m.setAttribute('data-ag-overview-menu', '');
      }
    };
    requestAnimationFrame(() => requestAnimationFrame(mark));
  }
  const onOverviewMenuKey = (e) => {
    if (e.key === 'Enter' || e.key === ' ') tagOverviewMenu(e);
  };
  document.addEventListener('pointerdown', tagOverviewMenu, true);
  document.addEventListener('keydown', onOverviewMenuKey, true);

  window.__agSkin = {
    get() { return { light, dark }; },
    set(kind, value) {
      if (kind === 'light' && LIGHT.indexOf(value) >= 0) {
        light = value;
        save(LS_LIGHT, value);
      } else if (kind === 'dark' && DARK.indexOf(value) >= 0) {
        dark = value;
        save(LS_DARK, value);
      } else {
        return false;
      }
      lastKey = '';
      apply();
      return true;
    },
    refresh() { lastKey = ''; apply(); }
  };

  apply();
  injectSkinSection();

  if (ctx && typeof ctx.onCleanup === 'function') {
    ctx.onCleanup(() => {
      try { observer.disconnect(); } catch (e) {}
      if (bodyWatch) clearInterval(bodyWatch);
      if (titleBarTimer) clearTimeout(titleBarTimer);
      if (headObserver) headObserver.disconnect();
      document.removeEventListener('click', onSkinClick);
      document.removeEventListener('pointerdown', tagOverviewMenu, true);
      document.removeEventListener('keydown', onOverviewMenuKey, true);
      if (paneObserver) paneObserver.disconnect();
      if (mq && mq.removeEventListener) mq.removeEventListener('change', apply);
    });
  }
})();
