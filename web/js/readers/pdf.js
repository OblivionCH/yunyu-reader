// 云屿读书 · PDF 渲染器（pdf.js 3.11.174 legacy 构建）
// 亮点：占位尺寸 + 仅渲染当前页附近（±2 渲染，±4 外释放 canvas）；支持密码、书签目录、适合宽度
import { clamp } from '../core.js';

export async function createPdf(ctx) {
  const { host, bytes, callbacks: cb } = ctx;
  let prefs = ctx.prefs;
  let destroyed = false;
  const lib = window.pdfjsLib;
  if (!lib) throw new Error('PDF 引擎未加载（vendor/pdf.min.js）');
  lib.GlobalWorkerOptions.workerSrc = new URL('vendor/pdf.worker.min.js', document.baseURI).href;

  let pdf = null;
  let scrollEl = null;
  let pagesEl = null;
  let pages = [];           // 1-based → pages[num-1]
  let numPages = 0;
  let baseW = [0], baseH = [0];
  let fitScale = 1, scale = 1;
  let curPage = 1;
  let curFraction = 0;
  let rafId = 0;
  let obs = null;
  let dpr = Math.min(window.devicePixelRatio || 1, 2);
  let lastWidth = 0;
  let ready = false;
  const initial = ctx.initial || null;

  async function loadDoc(password) {
    const task = lib.getDocument({
      data: bytes.slice(),
      password,
      isEvalSupported: false,
      useSystemFonts: true,
    });
    return await task.promise;
  }

  try {
    pdf = await loadDoc();
  } catch (e) {
    if (e && e.name === 'PasswordException') {
      let pw = null;
      try { pw = await ctx.askPassword(); } catch { pw = null; }
      if (pw == null) { cb.onError(Object.assign(new Error('已取消输入密码'), { cancelled: true })); return noop(); }
      try {
        pdf = await loadDoc(pw);
      } catch (e2) {
        cb.onError(new Error(e2 && e2.name === 'PasswordException' ? '密码不正确，无法打开这份 PDF' : `PDF 打开失败：${(e2 && e2.message) || e2}`));
        return noop();
      }
    } else {
      cb.onError(new Error(`PDF 打开失败：${(e && e.message) || e || '未知错误'}`));
      return noop();
    }
  }
  if (destroyed) { try { pdf.destroy(); } catch { /* ignore */ } return noop(); }

  numPages = pdf.numPages || 0;
  if (!numPages) { cb.onError(new Error('这份 PDF 没有页面')); return noop(); }

  // 取每页基础尺寸（只读页面字典，不渲染）
  baseW = new Array(numPages + 1); baseH = new Array(numPages + 1);
  {
    let next = 1;
    const worker = async () => {
      while (next <= numPages && !destroyed) {
        const n = next++;
        try {
          const pg = await pdf.getPage(n);
          const vp = pg.view || [0, 0, 595, 842];
          baseW[n] = Math.max(1, vp[2] - vp[0]);
          baseH[n] = Math.max(1, vp[3] - vp[1]);
        } catch { baseW[n] = 595; baseH[n] = 842; }
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, numPages) }, worker));
  }
  if (destroyed) return noop();

  // 目录（outline）
  let toc = null;
  try {
    const outline = await pdf.getOutline();
    if (outline && outline.length && !destroyed) {
      const flat = [];
      const resolvePage = async (dest) => {
        try {
          let d = dest;
          if (typeof d === 'string') d = await pdf.getDestination(d);
          if (!Array.isArray(d) || !d.length) return null;
          const ref = d[0];
          if (typeof ref === 'number') return ref + 1;
          const idx = await pdf.getPageIndex(ref);
          return idx + 1;
        } catch { return null; }
      };
      const walk = async (items, depth) => {
        for (const it of items) {
          if (flat.length >= 400) return;
          const page = await resolvePage(it.dest);
          const label = String(it.title || '').replace(/\s+/g, ' ').trim();
          if (label) flat.push({ label: label.slice(0, 80), depth, target: page });
          if (it.items && it.items.length) await walk(it.items, depth + 1);
        }
      };
      await walk(outline, 0);
      if (flat.some((f) => f.target)) toc = flat.filter((f) => f.target);
    }
  } catch { /* 没有目录也能读 */ }
  if (!destroyed) cb.onToc(toc && toc.length ? toc : null);

  // DOM
  host.innerHTML = '';
  scrollEl = document.createElement('div');
  scrollEl.className = 'pdf-scroll';
  pagesEl = document.createElement('div');
  pagesEl.className = 'pdf-pages';
  scrollEl.appendChild(pagesEl);
  host.appendChild(scrollEl);
  pages = [];
  for (let n = 1; n <= numPages; n++) {
    const div = document.createElement('div');
    div.className = 'pdf-page';
    div.dataset.page = String(n);
    const p = { num: n, div, canvas: null, renderedScale: 0, rendering: false, token: 0 };
    pages.push(p);
    pagesEl.appendChild(div);
  }

  function computeScale() {
    const availW = Math.max(160, scrollEl.clientWidth || host.clientWidth || 320);
    let maxW = 1;
    for (let n = 1; n <= numPages; n++) if (baseW[n] && baseW[n] > maxW) maxW = baseW[n];
    fitScale = availW / maxW;
    scale = fitScale * (Number(prefs.pdfZoom) || 1);
  }

  function layoutPages() {
    computeScale();
    for (const p of pages) {
      p.div.style.width = Math.round(baseW[p.num] * scale) + 'px';
      p.div.style.height = Math.round(baseH[p.num] * scale) + 'px';
    }
    // 已渲染的 canvas 与新尺度不一致：释放后由窗口按需重绘
    for (const p of pages) {
      if (p.canvas && Math.abs(p.renderedScale - scale) > 0.001) freeCanvas(p);
    }
  }

  function freeCanvas(p) {
    p.token++;
    p.renderedScale = 0;
    if (p.canvas) {
      p.canvas.width = 0; p.canvas.height = 0;
      p.canvas.remove();
      p.canvas = null;
    }
  }

  async function renderPage(p) {
    if (destroyed || p.rendering) return;
    if (p.canvas && Math.abs(p.renderedScale - scale) < 0.001) return;
    p.rendering = true;
    const token = ++p.token;
    const myScale = scale;
    try {
      const page = await pdf.getPage(p.num);
      if (destroyed || token !== p.token) return;
      const vp = page.getViewport({ scale: myScale * dpr });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.floor(vp.width));
      canvas.height = Math.max(1, Math.floor(vp.height));
      canvas.className = 'pdf-canvas';
      const c2d = canvas.getContext('2d', { alpha: false });
      c2d.fillStyle = '#ffffff';
      c2d.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: c2d, viewport: vp }).promise;
      if (destroyed || token !== p.token) return;
      if (p.canvas) p.canvas.remove();
      p.canvas = canvas;
      p.renderedScale = myScale;
      p.div.appendChild(canvas);
    } catch (e) {
      if (!destroyed) console.warn('pdf render page failed:', p.num, e);
    } finally {
      p.rendering = false;
    }
  }

  function pageTop(p) {
    // 相对滚动容器
    return p.div.offsetTop;
  }

  function findCurPage() {
    const y = scrollEl.scrollTop + scrollEl.clientHeight * 0.35;
    let lo = 1, hi = numPages, ans = 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (pageTop(pages[mid - 1]) <= y + 1) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  function emit() {
    const p = pages[curPage - 1];
    let frac = 0;
    if (p) {
      const top = p.div.offsetTop;
      const h = p.div.offsetHeight || 1;
      frac = clamp((scrollEl.scrollTop - top) / h, 0, 0.999);
    }
    curFraction = frac;
    const percent = clamp((curPage - 1 + frac) / numPages, 0, 1);
    const pageText = `第 ${curPage} / ${numPages} 页`;
    // 目录当前项（最后一个起始页 ≤ 当前页的条目）与该章内进度
    let secIndex = -1;
    let secProgress = 0;
    if (toc && toc.length) {
      for (let i = 0; i < toc.length; i++) {
        const t = Number(toc[i].target) || 0;
        if (t && t <= curPage) secIndex = i;
      }
      if (secIndex >= 0) {
        const startPage = Number(toc[secIndex].target) || 1;
        let endPage = numPages + 1;
        for (let i = secIndex + 1; i < toc.length; i++) {
          const t = Number(toc[i].target) || 0;
          if (t > startPage) { endPage = t; break; }
        }
        // 与 TXT 一致：按「已读页数 / 本章页数」计，刚到章首页也有进度
        secProgress = clamp((curPage - startPage + 1 + frac) / Math.max(1, endPage - startPage), 0, 1);
      }
    }
    cb.onProgress({
      percent,
      label: pageText,
      pageText,
      locator: { page: curPage },
      secIndex,
      secProgress,
    });
  }

  function updateWindow() {
    if (destroyed || !pages.length) return;
    const cur = findCurPage();
    curPage = cur;
    const RENDER = 2, KEEP = 4;
    for (let n = Math.max(1, cur - RENDER); n <= Math.min(numPages, cur + RENDER); n++) renderPage(pages[n - 1]);
    for (const p of pages) {
      if (p.canvas && Math.abs(p.num - cur) > KEEP) freeCanvas(p);
    }
    emit();
  }

  function onScroll() {
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      if (destroyed) return;
      const cur = findCurPage();
      if (cur !== curPage) updateWindow(); else emit();
    });
  }

  function scrollToPage(n) {
    const target = clamp(Math.round(n), 1, numPages);
    const p = pages[target - 1];
    if (!p) return;
    scrollEl.scrollTo({ top: Math.max(0, pageTop(p) - 4), behavior: 'auto' });
    curPage = target;
    updateWindow();
  }

  scrollEl.addEventListener('scroll', onScroll, { passive: true });

  if (typeof ResizeObserver !== 'undefined') {
    obs = new ResizeObserver(() => {
      if (destroyed || !ready) return;
      const w = scrollEl.clientWidth;
      if (!w || Math.abs(w - lastWidth) < 1) return;
      lastWidth = w;
      const keep = curPage;
      layoutPages();
      scrollToPage(keep);
    });
    obs.observe(scrollEl);
  }

  // 首次布局
  lastWidth = scrollEl.clientWidth;
  layoutPages();
  const startPage = initial && initial.locator && initial.locator.page ? initial.locator.page : 1;
  scrollEl.scrollTop = Math.max(0, pageTop(pages[clamp(Math.round(startPage), 1, numPages) - 1]) - 4);
  ready = true;
  curPage = findCurPage();
  updateWindow();
  cb.onReady();

  return {
    applyPrefs(np) {
      const zoomChanged = Math.abs((Number(np.pdfZoom) || 1) - (Number(prefs.pdfZoom) || 1)) > 0.001;
      prefs = np;
      if (zoomChanged && ready) {
        const keep = curPage;
        layoutPages();
        scrollToPage(keep);
      }
    },
    next() { if (curPage < numPages) scrollToPage(curPage + 1); },
    prev() { if (curPage > 1) scrollToPage(curPage - 1); },
    goTo(target) { if (target) scrollToPage(Number(target) || 1); },
    goPercent(p) { scrollToPage(1 + Math.round(clamp(p, 0, 1) * (numPages - 1))); },
    goLocator(loc) { if (loc && loc.page) scrollToPage(loc.page); },
    current() { return { percent: clamp((curPage - 1 + curFraction) / numPages, 0, 1), locator: { page: curPage } }; },
    destroy() {
      destroyed = true;
      if (obs) { try { obs.disconnect(); } catch { /* ignore */ } }
      if (rafId) cancelAnimationFrame(rafId);
      for (const p of pages) freeCanvas(p);
      try { pdf.destroy(); } catch { /* ignore */ }
      host.innerHTML = '';
    },
  };
}

function noop() {
  return {
    applyPrefs() {}, next() {}, prev() {}, goTo() {}, goPercent() {}, goLocator() {}, current() { return null; }, destroy() {},
  };
}
