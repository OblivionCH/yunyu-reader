// 云屿读书 · EPUB 渲染器（epub.js 0.3.93）
// 流程：ArrayBuffer → ePub → renderTo → 注册主题/字体 → display(cfi) → relocated 产出进度
import { THEMES, fontOf, isDesktopLayout } from '../store.js';
import { clamp } from '../core.js';

// 双栏（左右两页并排）：仅桌面版式 + 翻页模式 + 偏好双栏时生效
function twoColsOn(prefs) {
  return prefs.columns === 2 && prefs.flow !== 'scrolled' && isDesktopLayout();
}

function rgba(hex, a) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!m) return `rgba(120,120,120,${a})`;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

// epub.js 0.3.93 的 themes.register(name, string) 会把字符串当成样式表 URL；
// 因此这里注册「规则对象」，并把 !important 直接写进属性值。
function themeRules(t) {
  const rules = {
    'html, body': { 'background-color': 'transparent !important', 'color': `${t.ink} !important` },
    'a, a:visited': { 'color': `${t.accent} !important` },
    '::selection': { 'background': rgba(t.accent, 0.22) },
    'img, svg, image': { 'max-width': '100% !important', 'height': 'auto !important' },
  };
  if (t.dark) {
    rules['p, div, section, article, main, aside, li, blockquote, td, th, h1, h2, h3, h4, h5, h6'] = {
      'background-color': 'transparent !important', 'color': 'inherit !important', 'border-color': 'rgba(255,255,255,.16) !important',
    };
    rules['table, tr'] = { 'background-color': 'transparent !important' };
  }
  return rules;
}

function flattenNav(items, depth = 0, out = []) {
  for (const it of items || []) {
    const label = String(it.label || '').replace(/\s+/g, ' ').trim();
    if (label && it.href) out.push({ label: label.slice(0, 80), depth, target: it.href });
    if (it.subitems && it.subitems.length) flattenNav(it.subitems, depth + 1, out);
  }
  return out;
}

export async function createEpub(ctx) {
  const { host, bytes, callbacks: cb } = ctx;
  let prefs = ctx.prefs;
  let theme = ctx.theme;
  let destroyed = false;
  let book = null;
  let rendition = null;
  let toc = [];
  let locationsReady = false;
  let locationsRunning = false;
  let lastLoc = null;
  let lastHref = '';
  let starting = false;
  let startToken = 0;
  let turnDir = 0;
  let turnTimer = 0;

  const mk = window.ePub;
  if (!mk) throw new Error('EPUB 引擎未加载（vendor/epub.min.js）');
  if (!window.JSZip) throw new Error('JSZip 未加载（vendor/jszip.min.js）');

  const wrap = document.createElement('div');
  wrap.className = 'epub-wrap';
  host.innerHTML = '';
  host.appendChild(wrap);

  book = mk(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  book.loaded.navigation
    .then((nav) => {
      toc = flattenNav(nav && nav.toc);
      if (destroyed) return;
      cb.onToc(toc.length ? toc : null);
      // 目录晚于首次定位到达：补一次当前章索引/标签，让目录高亮与进度细线立即可用
      if (lastLoc && lastHref) {
        const ti = tocIndexOf(lastHref);
        lastLoc = { ...lastLoc, secIndex: ti, label: (ti >= 0 ? toc[ti].label : '') || lastLoc.label };
        cb.onProgress({ ...lastLoc });
      }
    })
    .catch(() => { toc = []; if (!destroyed) cb.onToc(null); });

  function tocIndexOf(href) {
    if (!href) return -1;
    const clean = String(href).split('#')[0];
    let best = -1;
    for (let i = 0; i < toc.length; i++) {
      const t = String(toc[i].target || '').split('#')[0];
      if (!t) continue;
      if (t === clean || clean.endsWith('/' + t) || t.endsWith('/' + clean)) best = i;
    }
    return best;
  }

  function emitProgress(loc) {
    if (destroyed || !loc || !loc.start) return;
    const start = loc.start;
    const cfi = start.cfi;
    if (!cfi) return;
    let percent = 0;
    if (locationsReady && book.locations && book.locations.length()) {
      try { percent = book.locations.percentageFromCfi(cfi) || 0; } catch { percent = 0; }
    } else {
      const idx = typeof start.index === 'number' ? start.index : 0;
      const len = (book.spine && book.spine.length) || 1;
      percent = clamp(idx / len, 0, 0.999);
      if (loc.atEnd) percent = 1;
    }
    if (loc.atEnd) percent = 1;
    percent = clamp(percent, 0, 1);
    const disp = start.displayed || {};
    const pageText = disp.total ? `本页 ${disp.page} / ${disp.total}` : '';
    const ti = tocIndexOf(start.href);
    const label = (ti >= 0 ? toc[ti].label : '') || '正文';
    const secProgress = disp.total ? clamp((Number(disp.page) || 1) / disp.total, 0, 1) : 0;
    lastHref = start.href || '';
    lastLoc = { percent, label, pageText, locator: { cfi }, atEnd: !!loc.atEnd, secIndex: ti, secProgress };
    cb.onProgress({ ...lastLoc });
  }

  async function generateLocations() {
    if (locationsRunning || locationsReady) return;
    locationsRunning = true;
    try {
      await book.locations.generate(1200);
      if (destroyed) return;
      locationsReady = true;
      if (rendition) emitProgress(rendition.currentLocation());
    } catch (e) {
      // 某些简化 EPUB 生成 locations 会失败，此时退化为按 spine 估算
      console.warn('locations generate failed', e);
    } finally {
      locationsRunning = false;
    }
  }

  function applyTypography(r) {
    r.themes.select('yy_' + theme.id);
    try { r.themes.fontSize(prefs.fontSize + 'px'); } catch { /* ignore */ }
    try { r.themes.override('line-height', String(prefs.lineHeight), true); } catch { /* ignore */ }
    try { r.themes.font(fontOf(prefs.font).stack); } catch { /* ignore */ }
  }

  function hookContent(r) {
    r.hooks.content.register((contents) => {
      const doc = contents.document;
      const win = contents.window;
      if (!doc) return;
      let lastSwipe = 0;
      doc.addEventListener('click', (e) => {
        if (Date.now() - lastSwipe < 500) return;
        const t = e.target;
        if (t && t.closest && t.closest('a')) return; // 链接交给 epub.js 自己处理
        if (win.getSelection && String(win.getSelection()).length > 0) return;
        const w = win.innerWidth || 1;
        const x = typeof e.clientX === 'number' ? e.clientX : w / 2;
        cb.onZone(x < w * 0.3 ? 'prev' : x > w * 0.7 ? 'next' : 'toggle', e.clientX, e.clientY);
      });
      let ts = null;
      doc.addEventListener('touchstart', (e) => {
        if (e.touches && e.touches.length === 1) ts = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() };
        else ts = null;
      }, { passive: true });
      doc.addEventListener('touchend', (e) => {
        if (!ts || !e.changedTouches || e.changedTouches.length !== 1) { ts = null; return; }
        const dx = e.changedTouches[0].clientX - ts.x;
        const dy = e.changedTouches[0].clientY - ts.y;
        ts = null;
        if (Math.abs(dx) > 46 && Math.abs(dx) > Math.abs(dy) * 1.5) {
          lastSwipe = Date.now();
          cb.onSwipe(dx < 0 ? 1 : -1);
        }
      }, { passive: true });
    });
  }

  async function start(initialCfi) {
    const myToken = ++startToken;
    starting = true;
    wrap.innerHTML = '';
    const flow = prefs.flow === 'scrolled' ? 'scrolled' : 'paginated';
    const r = book.renderTo(wrap, {
      width: '100%',
      height: '100%',
      flow,
      manager: flow === 'scrolled' ? 'continuous' : 'default',
      spread: twoColsOn(prefs) ? 'always' : 'none',
      allowScriptedContent: false,
    });
    rendition = r;
    for (const t of THEMES) r.themes.register('yy_' + t.id, themeRules(t));
    applyTypography(r);
    r.on('relocated', (loc) => {
      if (r !== rendition) return;
      emitProgress(loc);
      // 翻页完成（relocated 在 reportLocation 的 rAF 里发出）：播放入场过渡
      if (turnDir) {
        const d = turnDir;
        turnDir = 0;
        clearTimeout(turnTimer);
        turnAnim(d);
      }
    });
    hookContent(r);
    let ok = true;
    try {
      await r.display(initialCfi || undefined);
    } catch (e) {
      if (myToken !== startToken) return;
      if (initialCfi) {
        try { await r.display(); } catch (e2) { ok = false; cb.onError(e2); }
      } else { ok = false; cb.onError(e); }
    }
    if (destroyed || myToken !== startToken) return;
    starting = false;
    if (ok) { cb.onReady(); generateLocations(); }
  }

  await start(ctx.initial && ctx.initial.locator ? ctx.initial.locator.cfi : null);

  // 翻页轻滑入过渡（epub.js 自身直接改 container.scrollLeft，无法用 CSS 平滑，这里在整页层做位移淡入）
  function turnAnim(dir) {
    wrap.classList.remove('turn-next', 'turn-prev');
    void wrap.offsetWidth;
    wrap.classList.add(dir > 0 ? 'turn-next' : 'turn-prev');
  }
  wrap.addEventListener('animationend', () => wrap.classList.remove('turn-next', 'turn-prev'));

  return {
    async applyPrefs(np, nt) {
      const flowChanged = np.flow !== prefs.flow;
      const colsChanged = twoColsOn(np) !== twoColsOn(prefs);
      prefs = np; theme = nt;
      if (!rendition) return;
      if (flowChanged || colsChanged) {
        const cfi = (lastLoc && lastLoc.locator.cfi) || null;
        const old = rendition;
        rendition = null;
        try { old.destroy(); } catch { /* ignore */ }
        await start(cfi);
      } else {
        try {
          rendition.themes.register('yy_' + theme.id, themeRules(theme));
          applyTypography(rendition);
        } catch (e) { console.warn('apply epub prefs failed', e); }
      }
    },
    next() {
      if (!rendition) return;
      // epub.js 的 relocated 在 next() 的 promise 之后才由 rAF 发出，用标志位等下一次定位再播过渡
      turnDir = 1;
      clearTimeout(turnTimer);
      turnTimer = setTimeout(() => { turnDir = 0; }, 900);
      rendition.next().catch(() => {});
    },
    prev() {
      if (!rendition) return;
      turnDir = -1;
      clearTimeout(turnTimer);
      turnTimer = setTimeout(() => { turnDir = 0; }, 900);
      rendition.prev().catch(() => {});
    },
    goTo(target) { if (rendition && target) rendition.display(target).catch(() => {}); },
    goPercent(p) {
      if (!rendition) return;
      if (!locationsReady || !book.locations.length()) { cb.onNotice && cb.onNotice('目录定位仍在生成中，请稍候再拖动进度'); return; }
      const cfi = book.locations.cfiFromPercentage(clamp(p, 0, 0.995));
      if (cfi) rendition.display(cfi).catch(() => {});
    },
    goLocator(loc) { if (rendition && loc && loc.cfi) rendition.display(loc.cfi).catch(() => {}); },
    current() { return lastLoc; },
    destroy() {
      destroyed = true;
      startToken++;
      clearTimeout(turnTimer);
      try { if (rendition) rendition.destroy(); } catch { /* ignore */ }
      try { book.destroy(); } catch { /* ignore */ }
      wrap.innerHTML = '';
    },
  };
}
