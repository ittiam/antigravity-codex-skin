/**
 * 幽林深色 · Antigravity 独立皮肤运行时
 *
 * 由 daemon 在 document_start 注入到主窗口与 plugin:// iframe。
 * 不依赖 antigravity-codex-theme：明暗、预设与皮肤标记都由本脚本自行维护。
 *
 * 设计约定：
 * - 每个 frame 都维护自己的 data-ag-* 属性；主窗口额外负责标题栏、字体清理与菜单打标。
 * - 皮肤值只有 meadow / forest-night 两套；localStorage 仅作兼容旧设置，缺失时使用默认值。
 * - window.__AG_FOREST_SKIN_FORCED_MODE__ 由 daemon 写入，用于让 plugin:// iframe 跟随主窗口明暗。
 */
(function () {
  'use strict';

  const root = document.documentElement;
  if (!root) return;

  // 热更新时先拆掉上一轮运行时，避免 observer / listener 叠加。
  if (typeof window.__agForestSkinDispose === 'function') {
    try {
      window.__agForestSkinDispose();
    } catch (e) {}
  }

  const LS_LIGHT = 'ag-skin-light';
  const LS_DARK = 'ag-skin-dark';
  const LIGHT = ['default', 'meadow'];
  const DARK = ['default', 'forest-night'];
  const DEFAULT_LIGHT = 'meadow';
  const DEFAULT_DARK = 'forest-night';

  const read = (key) => {
    try {
      return localStorage.getItem(key) || '';
    } catch (e) {
      return '';
    }
  };
  const save = (key, value) => {
    try {
      localStorage.setItem(key, value);
    } catch (e) {}
  };

  let light = LIGHT.indexOf(read(LS_LIGHT)) >= 0 ? read(LS_LIGHT) : DEFAULT_LIGHT;
  let dark = DARK.indexOf(read(LS_DARK)) >= 0 ? read(LS_DARK) : DEFAULT_DARK;
  save(LS_LIGHT, light);
  save(LS_DARK, dark);

  const isTopFrame = (() => {
    try {
      return window.top === window;
    } catch (e) {
      return false;
    }
  })();

  const forcedMode = (() => {
    const value = window.__AG_FOREST_SKIN_FORCED_MODE__;
    return value === 'dark' || value === 'light' ? value : '';
  })();

  const osName = (() => {
    const platform =
      (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '';
    const text = (platform + ' ' + (navigator.userAgent || '')).toLowerCase();
    if (text.indexOf('win') >= 0) return 'win32';
    if (text.indexOf('mac') >= 0) return 'darwin';
    return 'linux';
  })();

  // 优先读取 Antigravity 自身写入的 body class / color-scheme；data-ag-skin-mode 是本脚本
  // 上一轮写的，放在最后兜底。刻意不读写 data-ag-theme-mode / data-ag-preset：
  // codex-theme 即使关闭 theme 模块也会周期移除这两个属性，皮肤只依赖自己的标记才能稳定共存。
  function detectMode() {
    if (forcedMode) return forcedMode;
    const body = document.body;
    if (body) {
      const cls = body.classList;
      if (cls.contains('dark') || cls.contains('dark-theme') || cls.contains('theme-dark')) return 'dark';
      if (cls.contains('light') || cls.contains('light-theme') || cls.contains('theme-light')) return 'light';
    }
    let scheme = '';
    try {
      scheme = (getComputedStyle(root).colorScheme || '').toLowerCase();
    } catch (e) {}
    if (scheme.indexOf('dark') >= 0) return 'dark';
    if (scheme.indexOf('light') >= 0) return 'light';
    const attr = root.getAttribute('data-ag-skin-mode');
    if (attr === 'dark' || attr === 'light') return attr;
    const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    return mq && mq.matches ? 'dark' : 'light';
  }

  let lastKey = '';
  let titleBarTimer = 0;
  let stylePlaced = false;

  // 窗口右上角按钮由 Electron titleBarOverlay 绘制，独立皮肤需要自己同步颜色；
  // CSS 可能尚未解析出 --ag-titlebar-bg，用两套皮肤的固定值兜底。
  function syncTitleBar() {
    if (!isTopFrame) return;
    try {
      const native = window.electronNative;
      if (!native || typeof native.setTitleBarOverlay !== 'function') return;
      const darkMode = detectMode() === 'dark';
      const cs = getComputedStyle(root);
      const fallback = darkMode ? '#1D4033' : '#EBF0EA';
      // 切到 Antigravity 默认主题时皮肤样式表被禁用，--ag-titlebar-bg 不再存在；
      // 优先读宿主自己的 --shell / --sidebar，两者才是原生标题栏的底色。
      const color =
        cs.getPropertyValue('--ag-titlebar-bg').trim() ||
        cs.getPropertyValue('--shell').trim() ||
        cs.getPropertyValue('--sidebar').trim() ||
        fallback;
      const symbolColor =
        cs.getPropertyValue('--foreground').trim() || (darkMode ? '#EAEFEA' : '#141614');
      native.setTitleBarOverlay({ color, symbolColor, height: 30 });
    } catch (e) {}
  }

  function scheduleTitleBar() {
    if (!isTopFrame) return;
    if (titleBarTimer) clearTimeout(titleBarTimer);
    titleBarTimer = setTimeout(syncTitleBar, 400);
  }

  // 「默认」皮肤直接停用皮肤样式表，让 Antigravity 原生变量完整接管明暗配色；
  // 重新选回 meadow / forest-night 时再启用。用 sheet.disabled 而不是移除节点，
  // 这样 daemon 的热更新仍然能更新同一张表。
  function syncStyleSheet(skin) {
    const style = document.getElementById('ag-forest-skin-style');
    if (!style) return;
    const disabled = skin === 'default';
    try {
      if (style.sheet) style.sheet.disabled = disabled;
      else style.disabled = disabled;
    } catch (e) {}
  }

  function apply() {
    const mode = detectMode();
    const skin = mode === 'dark' ? dark : light;
    const key = mode + '|' + skin + '|' + osName;
    if (key === lastKey) {
      scheduleTitleBar();
      syncStyleSheet(skin);
      return;
    }
    lastKey = key;
    root.setAttribute('data-ag-os', osName);
    root.setAttribute('data-ag-skin', skin);
    root.setAttribute('data-ag-skin-mode', mode);
    syncStyleSheet(skin);
    try {
      if (location.protocol === 'plugin:') root.setAttribute('data-ag-page-type', 'plugin');
    } catch (e) {}
    syncTitleBar();
    scheduleTitleBar();
  }

  // head 尚未创建时 style 会挂在 html 下；DOM 就绪后移到 head 末尾，保证覆盖顺序。
  function placeStyle() {
    const style = document.getElementById('ag-forest-skin-style');
    if (!style) return;
    const head = document.head;
    if (head && style.parentNode !== head) {
      head.appendChild(style);
      stylePlaced = true;
    } else if (head) {
      stylePlaced = true;
    }
    syncStyleSheet(detectMode() === 'dark' ? dark : light);
  }

  // 上游字体层接管后，清空 core 注入的自定义字体，避免盖掉皮肤的字号与正文排版。
  function dropUserFonts() {
    if (!isTopFrame) return;
    const el = document.getElementById('ag-user-fonts');
    if (el && el.textContent) el.textContent = '';
  }

  /* 文件预览的语法高亮走宿主自带的 Prism，但 prism_bundle.js 只注册了 markup、
     javascript、css 等常用语法，.vue 会退化成纯文本。这里在 Prism 就绪后补注册
     Vue 单文件组件语法：模板复用 markup；<script> 按 lang 选 TypeScript 或
     JavaScript；<style> 走 CSS；{{ }} 插值单独成 token。 */
  const VUE_SYNTAX_FLAG = '__agForestSkinVueSyntax';
  let vueSyntaxTimer = 0;

  function installVueSyntax() {
    if (window[VUE_SYNTAX_FLAG]) return true;
    const Prism = window.Prism;
    const langs = Prism && Prism.languages;
    if (!langs || !langs.markup || !langs.javascript || !langs.css) return false;
    if (typeof langs.extend !== 'function' || typeof langs.insertBefore !== 'function') return false;

    const inline = {};
    if (langs.typescript) {
      inline['script-ts'] = {
        pattern: /(<script\b[^>]*\blang\s*=\s*["']?(?:ts|tsx)["']?[^>]*>)[\s\S]*?(?=<\/script>)/i,
        lookbehind: true,
        greedy: true,
        inside: langs.typescript,
        alias: 'language-typescript'
      };
    }
    inline.script = {
      pattern: /(<script\b[^>]*>)[\s\S]*?(?=<\/script>)/i,
      lookbehind: true,
      greedy: true,
      inside: langs.javascript,
      alias: 'language-javascript'
    };
    inline.style = {
      pattern: /(<style\b[^>]*>)[\s\S]*?(?=<\/style>)/i,
      lookbehind: true,
      greedy: true,
      inside: langs.css,
      alias: 'language-css'
    };

    langs.vue = langs.extend('markup', {});
    // insertBefore 会用新对象替换 langs.vue，插入后必须重新取引用。
    langs.insertBefore('vue', 'tag', inline);
    langs.vue.interpolation = {
      pattern: /\{\{[\s\S]*?\}\}/,
      greedy: true,
      inside: {
        'interpolation-punctuation': { pattern: /^\{\{|\}\}$/, alias: 'punctuation' },
        expression: { pattern: /[\s\S]+/, inside: langs.javascript }
      }
    };
    window[VUE_SYNTAX_FLAG] = true;
    return true;
  }

  // document_start 注入时 Prism 还没加载（prism_bundle.js 是 defer），轮询到就绪为止。
  function scheduleVueSyntax() {
    if (!isTopFrame || vueSyntaxTimer || installVueSyntax()) return;
    let tries = 0;
    vueSyntaxTimer = setInterval(() => {
      if (installVueSyntax() || ++tries > 400) {
        clearInterval(vueSyntaxTimer);
        vueSyntaxTimer = 0;
      }
    }, 50);
  }
  scheduleVueSyntax();

  const observer = new MutationObserver(() => apply());
  observer.observe(root, {
    attributes: true,
    attributeFilter: ['class', 'style', 'data-ag-skin']
  });

  let bodyWatch = null;
  if (document.body) {
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  } else {
    let tries = 0;
    bodyWatch = setInterval(() => {
      if (document.body) {
        clearInterval(bodyWatch);
        bodyWatch = null;
        observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
        apply();
      } else if (++tries > 80) {
        clearInterval(bodyWatch);
        bodyWatch = null;
      }
    }, 125);
  }

  const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  if (mq && mq.addEventListener) mq.addEventListener('change', apply);

  let headObserver = null;
  if (isTopFrame && document.head) {
    headObserver = new MutationObserver(() => {
      dropUserFonts();
      if (!stylePlaced) placeStyle();
    });
    headObserver.observe(document.head, { childList: true, subtree: true, characterData: true });
  }
  dropUserFonts();
  placeStyle();

  /* 概览面板的「自定义显示模块」菜单由 base-ui 传送到 body 上，CSS 祖先选择器够不到；
     触发时打标，供 skin.css 的概览下拉规则取侧栏色。 */
  function tagOverviewMenu(e) {
    const t = e.target;
    if (!t || !t.closest || !t.closest('[data-testid="overview-panel-customize-trigger"]')) return;
    const mark = () => {
      for (const menu of document.querySelectorAll('[role="menu"][data-open]')) {
        menu.setAttribute('data-ag-overview-menu', '');
      }
    };
    requestAnimationFrame(() => requestAnimationFrame(mark));
  }
  const onOverviewMenuKey = (e) => {
    if (e.key === 'Enter' || e.key === ' ') tagOverviewMenu(e);
  };

  /* 工具参数 / 工具输出由 Pcd 渲染器固定输出为 label + Markdown，外层没有可依赖的
     稳定类名。这里按 label 文本给父块打标，skin.css 才能把整块切到 Maple Mono 并
     把正文权重压回 400。 */
  const TOOL_LABELS = {
    '工具参数': 'args',
    '工具输出': 'output',
    'Tool arguments': 'args',
    'Tool Output': 'output'
  };

  function tagToolBlocks(node) {
    if (!node || node.nodeType !== 1) return;
    const spans = [];
    if (node.matches && node.matches('span.text-secondary-foreground')) spans.push(node);
    if (node.querySelectorAll) {
      for (const span of node.querySelectorAll('span.text-secondary-foreground')) spans.push(span);
    }
    for (const span of spans) {
      const kind = TOOL_LABELS[(span.textContent || '').trim()];
      const block = span.parentElement;
      if (!kind || !block || block.hasAttribute('data-ag-tool-block')) continue;
      block.setAttribute('data-ag-tool-block', kind);
    }
  }

  /* 外观皮肤设置已从 Codex 主题页迁到 Antigravity 原生「外观界面」。
     原生设置页把各分组常驻在 DOM 里，只需找到 #theme 卡片并把两行皮肤追加到
     字号行之后；React 重建卡片时由 observer 重新补回。 */
  const SKIN_LABELS = { default: '默认', meadow: '草墨石砚', 'forest-night': '幽林深色' };
  let appearanceTimer = 0;

  function skinRowHtml(kind, title, desc, values, current) {
    const buttons = values
      .map((value) => {
        const pressed = value === current;
        return '<button type="button" data-ag-skin-button data-skin-kind="' + kind +
          '" data-skin-val="' + value + '" aria-pressed="' + (pressed ? 'true' : 'false') + '"' +
          (pressed ? ' data-pressed=""' : '') +
          ' class="inline-flex items-center justify-center transition-colors text-secondary-foreground outline-none cursor-pointer border-none shrink-0 select-none h-full hover:text-foreground data-[pressed]:bg-secondary data-[pressed]:text-foreground text-base px-2 rounded-md gap-1.5">' +
          (SKIN_LABELS[value] || value) + '</button>';
      })
      .join('');
    return '<div data-ag-skin-appearance class="py-2 px-3 w-full bg-transparent flex justify-between gap-4 items-center">' +
      '<div class="flex-1 flex flex-col gap-0.5"><div class="flex items-center gap-1.5"><span>' + title + '</span></div>' +
      '<div class="text-xs text-muted-foreground">' + desc + '</div></div>' +
      '<div class="shrink-0"><div role="group" data-slot="toggle-group" class="inline-flex items-center rounded-lg border border-border bg-secondary/20 p-0.5 gap-0.5 select-none h-8">' +
      buttons + '</div></div></div>';
  }

  function syncAppearanceSkin() {
    appearanceTimer = 0;
    if (!isTopFrame) return;
    const legacy = document.getElementById('ag-s-skin-section');
    if (legacy) legacy.remove();

    const dialog = document.querySelector('[role="dialog"]');
    if (!dialog) return;
    const card = dialog.querySelector('#theme .agy-card');
    if (!card) return;

    const current = { light, dark };
    let rows = card.querySelectorAll('[data-ag-skin-appearance]');
    if (rows.length !== 2) {
      for (const row of rows) row.remove();
      const template = document.createElement('div');
      template.innerHTML =
        skinRowHtml('light', '日间皮肤', '浅色模式下使用的界面配色', LIGHT, light) +
        skinRowHtml('dark', '夜间皮肤', '深色模式下使用的界面配色', DARK, dark);
      while (template.firstChild) card.appendChild(template.firstChild);
      rows = card.querySelectorAll('[data-ag-skin-appearance]');
    }

    for (const row of rows) {
      const first = row.querySelector('[data-skin-kind]');
      if (!first) continue;
      const kind = first.getAttribute('data-skin-kind');
      const currentValue = current[kind];
      for (const btn of row.querySelectorAll('[data-skin-kind]')) {
        const pressed = btn.getAttribute('data-skin-val') === currentValue;
        const nextPressed = String(pressed);
        // 外观面板会随宿主 DOM 更新反复同步，跳过同值属性写入以免放大样式重算。
        if (btn.getAttribute('aria-pressed') !== nextPressed) {
          btn.setAttribute('aria-pressed', nextPressed);
        }
        if (pressed) {
          if (!btn.hasAttribute('data-pressed')) btn.setAttribute('data-pressed', '');
        } else if (btn.hasAttribute('data-pressed')) {
          btn.removeAttribute('data-pressed');
        }
      }
    }
  }

  function scheduleAppearanceSkin() {
    if (appearanceTimer) return;
    appearanceTimer = setTimeout(syncAppearanceSkin, 120);
  }

  function onAppearanceSkinClick(e) {
    const btn = e.target && e.target.closest ? e.target.closest('[data-ag-skin-appearance] [data-skin-kind]') : null;
    if (!btn || !window.__agForestSkin) return;
    if (!window.__agForestSkin.set(btn.getAttribute('data-skin-kind'), btn.getAttribute('data-skin-val'))) return;
    syncAppearanceSkin();
  }

  const uiObserver = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) tagToolBlocks(node);
    }
    if (document.querySelector('[role="dialog"]')) scheduleAppearanceSkin();
  });
  uiObserver.observe(root, { childList: true, subtree: true });
  tagToolBlocks(document.documentElement);
  scheduleAppearanceSkin();

  let disposed = false;
  function dispose(removeStyle) {
    if (disposed) return;
    disposed = true;
    try {
      observer.disconnect();
    } catch (e) {}
    try {
      uiObserver.disconnect();
    } catch (e) {}
    if (bodyWatch) clearInterval(bodyWatch);
    if (headObserver) headObserver.disconnect();
    if (vueSyntaxTimer) clearInterval(vueSyntaxTimer);
    if (titleBarTimer) clearTimeout(titleBarTimer);
    if (appearanceTimer) clearTimeout(appearanceTimer);
    if (mq && mq.removeEventListener) mq.removeEventListener('change', apply);
    document.removeEventListener('pointerdown', tagOverviewMenu, true);
    document.removeEventListener('keydown', onOverviewMenuKey, true);
    document.removeEventListener('click', onAppearanceSkinClick);
    if (isTopFrame) {
      for (const row of document.querySelectorAll('[data-ag-skin-appearance]')) row.remove();
    }
    if (removeStyle) {
      const style = document.getElementById('ag-forest-skin-style');
      if (style) style.remove();
    }
    if (window.__agForestSkinDispose === dispose) window.__agForestSkinDispose = null;
    if (window.__agForestSkin && window.__agForestSkin.dispose === dispose) window.__agForestSkin = null;
  }

  if (isTopFrame) {
    document.addEventListener('pointerdown', tagOverviewMenu, true);
    document.addEventListener('keydown', onOverviewMenuKey, true);
    document.addEventListener('click', onAppearanceSkinClick);
    window.__agForestSkin = {
      get() {
        return { light, dark, mode: detectMode(), skin: detectMode() === 'dark' ? dark : light };
      },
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
      refresh() {
        lastKey = '';
        apply();
      },
      dispose
    };
  }

  window.__agForestSkinDispose = dispose;
  apply();
})();
