/**
 * Amark MCP App 运行时标记。
 *
 * Amark 的 CDP target 是 blob: iframe，target.title 会在加载过程中变成 blob URL，
 * 不能用于稳定识别。这里等页面自身出现标题或 vmark 根结构后再打标，
 * 样式只命中 html[data-ag-amark]，不会污染其它 MCP App。
 */
(function () {
  'use strict';

  function boot() {
    const root = document.documentElement;
    if (!root) {
      setTimeout(boot, 16);
      return;
    }

    if (typeof window.__agForestAmarkDispose === 'function') {
      try {
        window.__agForestAmarkDispose();
      } catch (e) {}
    }

    const STYLE_ID = 'ag-forest-amark-style';
    let style = null;
    let observer = null;
    let timer = 0;
    let disposed = false;

    function isAmark() {
      if (document.title === 'Amark') return true;
      return !!document.querySelector(
        '.vmark-shell, .vmark-home, .vmark-toolbar, .vmark-editor-stage'
      );
    }

    function stopWatching() {
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      if (timer) {
        clearInterval(timer);
        timer = 0;
      }
    }

    function ensureStyle() {
      if (disposed || !isAmark()) return false;
      root.setAttribute('data-ag-amark', '');
      if (!style || !style.isConnected) {
        style = document.getElementById(STYLE_ID);
        if (!style) {
          style = document.createElement('style');
          style.id = STYLE_ID;
          style.setAttribute('data-ag-amark-style', '');
        }
        (document.head || root).appendChild(style);
      }
      style.textContent = window.__AG_FOREST_AMARK_CSS__ || '';
      stopWatching();
      return true;
    }

    function dispose(removeStyle) {
      if (disposed) return;
      disposed = true;
      stopWatching();
      root.removeAttribute('data-ag-amark');
      if (removeStyle && style) style.remove();
      if (window.__agForestAmark && window.__agForestAmark.dispose === dispose) {
        window.__agForestAmark = null;
      }
      if (window.__agForestAmarkDispose === dispose) {
        window.__agForestAmarkDispose = null;
      }
    }

    window.__agForestAmarkDispose = dispose;
    window.__agForestAmark = { refresh: ensureStyle, dispose };

    if (ensureStyle()) return;

    observer = new MutationObserver(() => {
      ensureStyle();
    });
    observer.observe(root, { childList: true, subtree: true });

    let tries = 0;
    timer = setInterval(() => {
      if (ensureStyle() || ++tries > 200) {
        clearInterval(timer);
        timer = 0;
      }
    }, 50);
  }

  boot();
})();
