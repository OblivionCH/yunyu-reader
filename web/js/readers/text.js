// 云屿读书 · TXT 渲染器：编码自动识别 → 分章 → CSS 多栏翻页 / 整本滚动
import { decodeText, buildSections, clamp } from '../core.js';
import { debounce } from '../util.js';
import { isDesktopLayout } from '../store.js';

const GAP = 34;

export async function createText(ctx) {
  const { host, bytes, callbacks: cb } = ctx;
  let prefs = ctx.prefs;
  let destroyed = false;
  const { text, encoding } = decodeText(bytes);
  const sections = buildSections(text);
  const lens = sections.map((s) => Math.max(1, s.title.length + s.text.length));
  const total = lens.reduce((a, b) => a + b, 0) || 1;
  const before = [];
  let acc = 0;
  for (const l of lens) { before.push(acc); acc += l; }

  let mode = prefs.flow === 'scrolled' ? 'scroll' : 'page';

  // ---- 翻页模式状态 ----
  let viewport = null, cols = null, pageCount = 1, page = 0, sec = 0;
  // ---- 滚动模式状态 ----
  let scrollBox = null, secEls = [], secTops = [];
  let lastProgress = null;
  let relayoutTimer = 0;
  let scrollRaf = 0;
  let resizeObs = null;

  if (!text.trim()) sections[0] = { title: sections[0].title || '全文', text: '（空文件）' };

  cb.onToc(sections.length > 1 ? sections.map((s, i) => ({ label: s.title, depth: 0, target: i })) : null);

  const mkDiv = (cls) => { const d = document.createElement('div'); d.className = cls; return d; };
  const paragraphs = (body) => body.split(/\n+/).map((t) => t.trim()).filter(Boolean);

  // ================= 翻页模式 =================
  function buildPaged() {
    host.innerHTML = '';
    const root = mkDiv('tx-root');
    viewport = mkDiv('tx-viewport');
    cols = mkDiv('tx-cols');
    viewport.appendChild(cols);
    root.appendChild(viewport);
    host.appendChild(root);
  }

  function fillSection() {
    const s = sections[sec];
    cols.innerHTML = '';
    if (sections.length > 1 || s.title !== '全文') {
      const h = document.createElement('h2');
      h.className = 'tx-h';
      h.textContent = s.title;
      cols.appendChild(h);
    }
    const frag = document.createDocumentFragment();
    for (const p of paragraphs(s.text)) {
      const el = document.createElement('p');
      el.textContent = p;
      frag.appendChild(el);
    }
    cols.appendChild(frag);
  }

  // 每页栏数：仅桌面版式 + 翻页模式 + 偏好双栏时生效
  function colsPerPage() {
    return (prefs.columns === 2 && mode === 'page' && isDesktopLayout()) ? 2 : 1;
  }

  function measure(keepRatio) {
    if (mode !== 'page' || !viewport || !cols) return;
    const W = viewport.clientWidth, H = viewport.clientHeight;
    if (W < 40 || H < 40) return;
    const prevCount = pageCount;
    const ratio = prevCount > 1 ? page / (prevCount - 1) : 0;
    const k = colsPerPage();
    const colW = Math.max(80, (W - (k - 1) * GAP) / k);
    cols.style.width = W + 'px';
    cols.style.height = H + 'px';
    cols.style.columnWidth = colW + 'px';
    cols.style.columnGap = GAP + 'px';
    const sw = cols.scrollWidth;
    pageCount = Math.max(1, Math.ceil((sw + GAP) / (W + GAP)));
    page = keepRatio ? clamp(Math.round(ratio * (pageCount - 1)), 0, pageCount - 1) : clamp(page, 0, pageCount - 1);
    applyTransform();
    emit();
  }

  function applyTransform(animate) {
    if (!cols) return;
    const W = viewport.clientWidth;
    cols.classList.toggle('tx-anim', !!animate);
    cols.style.transform = `translate3d(${-page * (W + GAP)}px,0,0)`;
  }

  // 跨章节翻页：新章节从翻页方向轻滑入（旧章节已切换，无需保留）
  function slideEnter(dir) {
    if (!cols || !viewport) return;
    const step = viewport.clientWidth + GAP;
    const target = -page * step;
    cols.classList.remove('tx-anim');
    cols.style.transform = `translate3d(${dir > 0 ? target + step : target - step}px,0,0)`;
    void cols.offsetWidth;
    cols.classList.add('tx-anim');
    cols.style.transform = `translate3d(${target}px,0,0)`;
  }

  function openPagedAt(secIdx, pageIdx, ratio) {
    sec = clamp(secIdx || 0, 0, sections.length - 1);
    buildPaged();
    fillSection();
    page = 0;
    measure(false);
    if (pageIdx != null) page = clamp(pageIdx, 0, pageCount - 1);
    else if (ratio != null) page = clamp(Math.round(ratio * (pageCount - 1)), 0, pageCount - 1);
    applyTransform();
    emit();
  }

  function pagedNext() {
    if (page < pageCount - 1) { page++; applyTransform(true); emit(); }
    else if (sec < sections.length - 1) { sec++; buildPaged(); fillSection(); page = 0; measure(false); slideEnter(1); emit(); }
  }

  function pagedPrev() {
    if (page > 0) { page--; applyTransform(true); emit(); }
    else if (sec > 0) { sec--; buildPaged(); fillSection(); page = 0; measure(false); page = pageCount - 1; slideEnter(-1); emit(); }
  }

  function pagedPercent() {
    return clamp((before[sec] + lens[sec] * ((page + 1) / pageCount)) / total, 0, 1);
  }

  function pagedGoPercent(p) {
    p = clamp(p, 0, 1);
    const target = p * total;
    let targetSec = sections.length - 1;
    for (let i = 0; i < sections.length; i++) {
      if (target < before[i] + lens[i]) { targetSec = i; break; }
    }
    const frac = clamp((target - before[targetSec]) / lens[targetSec], 0, 0.9999);
    if (targetSec !== sec) { sec = targetSec; buildPaged(); fillSection(); }
    measure(false);
    page = clamp(Math.floor(frac * pageCount), 0, pageCount - 1);
    applyTransform();
    emit();
  }

  // ================= 滚动模式 =================
  function buildScroll() {
    host.innerHTML = '';
    scrollBox = mkDiv('tx-scroll');
    secEls = [];
    for (let i = 0; i < sections.length; i++) {
      const s = sections[i];
      const wrap = document.createElement('section');
      wrap.className = 'tx-sec';
      wrap.dataset.sec = String(i);
      if (sections.length > 1 || s.title !== '全文') {
        const h = document.createElement('h2');
        h.className = 'tx-h';
        h.textContent = s.title;
        wrap.appendChild(h);
      }
      const frag = document.createDocumentFragment();
      for (const p of paragraphs(s.text)) {
        const el = document.createElement('p');
        el.textContent = p;
        frag.appendChild(el);
      }
      wrap.appendChild(frag);
      scrollBox.appendChild(wrap);
      secEls.push(wrap);
    }
    host.appendChild(scrollBox);
    secTops = [];
    scrollBox.addEventListener('scroll', onScroll, { passive: true });
    measureScroll();
  }

  function measureScroll() {
    if (!scrollBox) return;
    secTops = secEls.map((el) => el.offsetTop);
  }

  function scrollMax() {
    return Math.max(0, (scrollBox ? scrollBox.scrollHeight - scrollBox.clientHeight : 0));
  }

  function scrollPercent() {
    const max = scrollMax();
    return max > 0 ? clamp(scrollBox.scrollTop / max, 0, 1) : 1;
  }

  function currentSecIndex() {
    if (!secTops.length) return 0;
    const y = (scrollBox ? scrollBox.scrollTop : 0) + 16;
    let lo = 0, hi = secTops.length - 1, ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (secTops[mid] <= y) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  function emitScroll() {
    if (!scrollBox) return;
    const ratio = scrollPercent();
    const si = currentSecIndex();
    let secProgress = 0;
    const el = secEls[si];
    if (el) {
      const h = Math.max(1, el.offsetHeight);
      secProgress = clamp((scrollBox.scrollTop + scrollBox.clientHeight - el.offsetTop) / h, 0, 1);
    }
    cb.onProgress({
      percent: ratio,
      label: sections[si] ? sections[si].title : '',
      pageText: `${Math.round(ratio * 100)}%`,
      locator: { sec: si, ratio },
      secIndex: si,
      secProgress,
    });
  }

  function onScroll() {
    if (scrollRaf) return;
    scrollRaf = requestAnimationFrame(() => { scrollRaf = 0; if (!destroyed && mode === 'scroll') emitScroll(); });
  }

  function scrollRestore(ratio) {
    if (!scrollBox) return;
    scrollBox.scrollTop = clamp(ratio, 0, 1) * scrollMax();
    measureScroll();
    emitScroll();
  }

  // ================= 公共 =================
  function emit() {
    if (mode === 'page') {
      lastProgress = {
        percent: pagedPercent(),
        label: sections[sec].title,
        pageText: `第 ${page + 1} / ${pageCount} 页`,
        locator: { sec, page, ratio: pageCount > 1 ? page / (pageCount - 1) : 0 },
        secIndex: sec,
        secProgress: pageCount > 0 ? clamp((page + 1) / pageCount, 0, 1) : 0,
      };
      cb.onProgress({ ...lastProgress });
    } else {
      emitScroll();
    }
  }

  function findSecByPercent(p) {
    const target = clamp(p, 0, 1) * total;
    for (let i = 0; i < sections.length; i++) if (target < before[i] + lens[i]) return i;
    return sections.length - 1;
  }

  function startWith(initial) {
    if (mode === 'page') {
      let s = 0, pg = null, ratio = null;
      if (initial && initial.locator) {
        s = clamp(Number(initial.locator.sec) || 0, 0, sections.length - 1);
        if (initial.locator.page != null) pg = Number(initial.locator.page) || 0;
        else if (initial.locator.ratio != null) ratio = Number(initial.locator.ratio) || 0;
      } else if (initial && initial.percent) {
        s = findSecByPercent(initial.percent);
      }
      openPagedAt(s, pg, ratio);
    } else {
      buildScroll();
      if (initial && initial.locator && initial.locator.ratio != null) scrollRestore(initial.locator.ratio);
      else if (initial && initial.percent != null) scrollRestore(initial.percent);
      else emitScroll();
    }
  }

  startWith(ctx.initial);
  cb.onReady(encoding ? `TXT · ${encoding}` : 'TXT');

  function switchMode(newMode) {
    if (newMode === mode) return;
    const cur = lastProgress || { percent: 0.5, locator: {} };
    const oldMode = mode;
    mode = newMode;
    if (mode === 'page') {
      let s, pg = 0;
      if (oldMode === 'scroll' && cur.locator && cur.locator.sec != null) {
        s = cur.locator.sec;
        pg = 0; // 进入时停在章节开头附近
      } else s = findSecByPercent(cur.percent || 0);
      openPagedAt(s, pg);
    } else {
      buildScroll();
      scrollRestore(cur.percent || 0);
    }
  }

  const onResize = debounce(() => {
    if (destroyed) return;
    if (mode === 'page') { if (viewport && cols) measure(true); }
    else measureScroll();
  }, 140);

  if (typeof ResizeObserver !== 'undefined') {
    resizeObs = new ResizeObserver(() => onResize());
    resizeObs.observe(host);
  }

  return {
    applyPrefs(np) {
      const newMode = np.flow === 'scrolled' ? 'scroll' : 'page';
      prefs = np;
      if (newMode !== mode) { switchMode(newMode); return; }
      if (mode === 'page') { measure(true); }
      else {
        // 字号变化后保持阅读比例
        const ratio = scrollPercent();
        requestAnimationFrame(() => { if (!destroyed && scrollBox) scrollRestore(ratio); });
      }
    },
    next() { if (mode === 'page') pagedNext(); else if (scrollBox) scrollBox.scrollBy({ top: scrollBox.clientHeight * 0.82, behavior: 'smooth' }); },
    prev() { if (mode === 'page') pagedPrev(); else if (scrollBox) scrollBox.scrollBy({ top: -scrollBox.clientHeight * 0.82, behavior: 'smooth' }); },
    goTo(target) {
      const si = clamp(Number(target) || 0, 0, sections.length - 1);
      if (mode === 'page') {
        if (si !== sec) { sec = si; buildPaged(); fillSection(); }
        measure(false);
        page = 0; applyTransform(); emit();
      } else if (scrollBox) {
        measureScroll();
        const top = (secEls[si] ? secEls[si].offsetTop : 0);
        scrollBox.scrollTo({ top, behavior: 'smooth' });
      }
    },
    goPercent(p) {
      if (mode === 'page') pagedGoPercent(p);
      else if (scrollBox) scrollBox.scrollTop = clamp(p, 0, 1) * scrollMax();
    },
    goLocator(loc) {
      if (!loc) return;
      if (mode === 'page') {
        if (loc.sec != null) {
          if (Number(loc.sec) !== sec) { sec = clamp(Number(loc.sec), 0, sections.length - 1); buildPaged(); fillSection(); }
          measure(false);
          page = loc.page != null ? clamp(Number(loc.page), 0, pageCount - 1) : clamp(Math.round((loc.ratio || 0) * (pageCount - 1)), 0, pageCount - 1);
          applyTransform(); emit();
        }
      } else if (scrollBox) scrollRestore(loc.ratio || 0);
    },
    current() { return lastProgress; },
    destroy() {
      destroyed = true;
      if (resizeObs) { try { resizeObs.disconnect(); } catch { /* ignore */ } }
      if (scrollRaf) cancelAnimationFrame(scrollRaf);
      onResize.cancel && onResize.cancel();
      host.innerHTML = '';
      viewport = cols = scrollBox = null;
    },
  };
}
