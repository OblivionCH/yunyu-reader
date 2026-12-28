// 云屿读书 · 阅读器外壳（全屏覆盖层）：工具栏、进度、书签、目录、界面设置，调度各格式渲染器
import { h, $, icon, debounce } from './util.js';
import { percentText, clamp, formatRelTime, detectFormat } from './core.js';
import { getGH, getPrefs, setPrefs, themeOf, THEMES, FONTS, fontOf, getProgress, setProgress, getMarks, addMark, removeMark, isDesktopLayout } from './store.js';
import { fetchBookBytes } from './github.js';
import { getLocalBytes, cacheGet, cachePut, CACHE_AUTO_MAX } from './locallib.js';
import { openSheet, closeTopSheet, hasOpenSheet, promptDialog, toast } from './ui.js';
import { createEpub } from './readers/epub.js';
import { createPdf } from './readers/pdf.js';
import { createText } from './readers/text.js';
import { createDoc } from './readers/doc.js';
import { createImage } from './readers/image.js';

let els = null;
let inited = false;
let prefs = getPrefs();
let current = null;      // 当前打开的书 { item, key, ctrl, toc, note, progress, marks, kind }
let token = 0;
let seeking = false;
let seekTimer = 0;
let swipeAt = 0;
let idleTimer = 0;
let readerSheets = [];
let wakeLock = null;

// ---------- 阅读常亮（Screen Wake Lock；不支持或被拒时静默忽略） ----------
async function requestWake() {
  if (wakeLock) return;
  if (typeof navigator === 'undefined' || !navigator.wakeLock || !navigator.wakeLock.request) return;
  try {
    const w = await navigator.wakeLock.request('screen');
    wakeLock = w;
    if (w && w.addEventListener) w.addEventListener('release', () => { if (wakeLock === w) wakeLock = null; });
  } catch { wakeLock = null; }
}
function releaseWake() {
  const w = wakeLock;
  wakeLock = null;
  if (w) { try { Promise.resolve(w.release()).catch(() => {}); } catch { /* ignore */ } }
}

function init() {
  if (inited) return;
  inited = true;
  prefs = getPrefs();
  els = {
    reader: $('#reader'),
    stage: $('#rd-stage'),
    host: $('#rd-host'),
    loading: $('#rd-loading'),
    loadingText: $('#rd-loading-text'),
    err: $('#rd-err'),
    title: $('#rd-title'),
    sub: $('#rd-sub'),
    back: $('#rd-back'),
    bm: $('#rd-bm'),
    prev: $('#rd-prev'),
    next: $('#rd-next'),
    slider: $('#rd-slider'),
    metaLeft: $('#rd-meta-left'),
    percent: $('#rd-percent'),
    tocBtn: $('#rd-toc-btn'),
    marksBtn: $('#rd-marks-btn'),
    setBtn: $('#rd-set-btn'),
  };
  els.back.innerHTML = icon('arrow-left', 22);
  els.bm.innerHTML = icon('bookmark', 21);
  els.prev.innerHTML = icon('chevron-left', 24);
  els.next.innerHTML = icon('chevron-right', 24);
  els.tocBtn.innerHTML = icon('toc', 20) + '<span>目录</span>';
  els.marksBtn.innerHTML = icon('bookmark', 20) + '<span>书签</span>';
  els.setBtn.innerHTML = icon('type', 20) + '<span>界面</span>';

  els.back.addEventListener('click', () => closeReader());
  els.bm.addEventListener('click', () => toggleBookmark());
  els.prev.addEventListener('click', () => goPrev());
  els.next.addEventListener('click', () => goNext());
  els.tocBtn.addEventListener('click', () => showToc());
  els.marksBtn.addEventListener('click', () => showBookmarks());
  els.setBtn.addEventListener('click', () => showSettings());

  els.slider.addEventListener('pointerdown', () => { seeking = true; });
  els.slider.addEventListener('input', () => {
    seeking = true;
    const v = Number(els.slider.value) / 1000;
    els.percent.textContent = progressLabel(v);
    clearTimeout(seekTimer);
    seekTimer = setTimeout(() => seekTo(v), 70);
  });
  els.slider.addEventListener('change', () => {
    clearTimeout(seekTimer);
    const v = Number(els.slider.value) / 1000;
    seekTo(v);
    setTimeout(() => { seeking = false; }, 450);
  });

  // 点按区域（文本 / PDF / 文档 / 图片的 host 内容；EPUB 由 iframe 内钩子回调 onZone）
  els.host.addEventListener('click', (e) => {
    if (!current || !current.ctrl) return;
    if (e.target.closest && e.target.closest('a, button, input, select, textarea, .rd-err-box')) return;
    if (window.getSelection && String(window.getSelection()).length > 0) return;
    if (Date.now() - swipeAt < 450) return;
    if (current.kind === 'image') { toggleChrome(); return; }
    const rect = els.host.getBoundingClientRect();
    const x = (e.clientX - rect.left) / (rect.width || 1);
    if (x < 0.3) goPrev(); else if (x > 0.7) goNext(); else toggleChrome();
  });

  // 滑动翻页（非 EPUB）
  let ts = null;
  els.host.addEventListener('touchstart', (e) => {
    if (e.touches && e.touches.length === 1) ts = { x: e.touches[0].clientX, y: e.touches[0].clientY }; else ts = null;
  }, { passive: true });
  els.host.addEventListener('touchend', (e) => {
    if (!ts || !e.changedTouches || e.changedTouches.length !== 1) { ts = null; return; }
    const dx = e.changedTouches[0].clientX - ts.x;
    const dy = e.changedTouches[0].clientY - ts.y;
    ts = null;
    if (Math.abs(dx) > 46 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      swipeAt = Date.now();
      onSwipe(dx < 0 ? 1 : -1);
    }
  }, { passive: true });

  // 键盘：← → 翻页，空格 / PageDown / PageUp 翻页，Home / End 首尾，Esc 退出
  document.addEventListener('keydown', (e) => {
    if (!current || els.reader.hidden) return;
    if (hasOpenSheet()) return;
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (e.key === 'Escape') { e.preventDefault(); closeReader(); }
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); goPrev(); }
    else if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') { e.preventDefault(); goNext(); }
    else if (e.key === 'Home') { e.preventDefault(); seekTo(0); }
    else if (e.key === 'End') { e.preventDefault(); seekTo(1); }
  });

  // 桌面版式：鼠标移到窗口顶部 / 底部区域时显示上下工具栏，移开后自动收起；点按中间区域仍可手动切换
  els.reader.addEventListener('mousemove', (e) => {
    if (!current || !isDesktopLayout()) return;
    const y = e.clientY, H = window.innerHeight || 0;
    if (y < 76 || y > H - 112) {
      if (els.reader.classList.contains('chrome-hidden')) setChrome(true);
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        if (current && isDesktopLayout() && !hasOpenSheet()) setChrome(false);
      }, 2600);
    }
  });

  // 版式在阅读中被切换（例如自动版式跨断点 / 网址参数）：重新套用样式并通知渲染器
  document.addEventListener('yy:layout', () => {
    if (!inited || !current) return;
    applyReaderStyle();
    if (current.ctrl) {
      try { Promise.resolve(current.ctrl.applyPrefs({ ...prefs }, themeOf(prefs.theme))).catch((e) => console.warn(e)); } catch (e) { console.warn(e); }
    }
  });

  // 切到后台时系统会自动释放常亮锁，回到前台且仍在阅读时重新申请
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && current && els && !els.reader.hidden) requestWake();
  });
}

// ---------- 主题 / 变量 ----------
function twoColsActive() {
  return !!(prefs.columns === 2 && isDesktopLayout() && prefs.flow !== 'scrolled' && current && (current.kind === 'text' || current.kind === 'epub'));
}

function applyReaderStyle() {
  const theme = themeOf(prefs.theme);
  els.reader.dataset.theme = theme.id;
  els.reader.dataset.cols = twoColsActive() ? '2' : '1';
  els.reader.style.setProperty('--rd-font', fontOf(prefs.font).stack);
  els.reader.style.setProperty('--rd-fs', prefs.fontSize + 'px');
  els.reader.style.setProperty('--rd-lh', String(prefs.lineHeight));
  readerSheets.forEach((s) => { if (s.sheet && s.sheet.el) s.sheet.el.dataset.theme = theme.id; });
}

// ---------- 进度持久化 ----------
const persistSoon = debounce(() => persistNow(), 260);
function persistNow() {
  if (!current || !current.progress) return;
  const p = current.progress;
  setProgress(current.key, {
    percent: p.percent || 0,
    label: p.label || '',
    pageText: p.pageText || '',
    locator: p.locator || {},
    title: current.item.title || '',
    format: current.item.format || '',
    source: current.item.source || '',
    folder: current.item.folder || '',
    name: current.item.name || '',
  });
}

// ---------- 书签 ----------
function sameLoc(a, b) {
  if (!a || !b) return false;
  if (a.cfi || b.cfi) return a.cfi === b.cfi;
  if (a.page != null || b.page != null) return a.page === b.page;
  if (a.sec != null || b.sec != null) {
    if (a.sec !== b.sec) return false;
    if (a.page != null && b.page != null) return a.page === b.page;
  }
  // 滚动比例类：1.2% 以内视为同一位置
  const pa = Number(a.ratio), pb = Number(b.ratio);
  if (Number.isFinite(pa) && Number.isFinite(pb)) return Math.abs(pa - pb) <= 0.012;
  return false;
}

function updateMarkBtn() {
  if (!els) return;
  const p = current && current.progress;
  const has = !!(p && current.marks && current.marks.some((m) => sameLoc(m.locator, p.locator)));
  els.bm.classList.toggle('active', has);
  els.bm.setAttribute('aria-pressed', has ? 'true' : 'false');
  els.bm.title = has ? '移除当前位置书签' : '添加书签';
}

function toggleBookmark() {
  if (!current || !current.progress) return;
  const p = current.progress;
  current.marks = getMarks(current.key);
  const existing = current.marks.find((m) => sameLoc(m.locator, p.locator));
  if (existing) {
    removeMark(current.key, existing.id);
    toast('已移除书签');
  } else {
    addMark(current.key, { locator: p.locator, percent: p.percent || 0, label: p.label || '', pageText: p.pageText || '' });
    toast(`已添加书签 · ${percentText(p.percent || 0)}`);
  }
  current.marks = getMarks(current.key);
  updateMarkBtn();
  const openMarkSheet = readerSheets.find((s) => s.kind === 'marks');
  if (openMarkSheet) openMarkSheet.rebuild();
}

// 进度百分比：刚开始读（>0%）时最少显示 1%，避免一直停在 0%
function progressLabel(p) {
  const v = clamp(Number(p) || 0, 0, 1);
  if (v <= 0) return '0%';
  return `${Math.max(1, Math.round(v * 100))}%`;
}
// ---------- 渲染器回调 ----------
function cbFor(myToken) {
  return {
    onProgress(p) {
      if (myToken !== token || !current) return;
      current.progress = p;
      els.slider.disabled = false;
      if (!seeking) els.slider.value = String(Math.round(clamp(p.percent || 0, 0, 1) * 1000));
      els.percent.textContent = progressLabel(p.percent || 0);
      els.metaLeft.textContent = p.pageText || '';
      els.sub.textContent = [p.label, current.note].filter(Boolean).join(' · ') || current.item.title;
      updateMarkBtn();
      persistSoon();
    },
    onToc(toc) {
      if (myToken !== token || !current) return;
      current.toc = toc && toc.length ? toc : null;
    },
    onReady(note) {
      if (myToken !== token || !current) return;
      current.note = note || '';
      els.loading.classList.remove('show');
      els.err.hidden = true;
      if (current.progress) els.sub.textContent = [current.progress.label, current.note].filter(Boolean).join(' · ');
      updateMarkBtn();
    },
    onError(err) {
      if (myToken !== token) return;
      if (err && err.cancelled) { closeReader(); return; }
      showError((err && err.message) || String(err));
    },
    onZone(zone) {
      if (myToken !== token || !current) return;
      if (zone === 'toggle') toggleChrome();
      else if (zone === 'prev') goPrev();
      else if (zone === 'next') goNext();
    },
    onSwipe(dir) {
      if (myToken !== token) return;
      onSwipe(dir);
    },
    onNotice(msg) {
      if (myToken === token) toast(msg);
    },
  };
}

// ---------- 打开 / 关闭 ----------
export async function openBook(item, opts = {}) {
  init();
  closeReader(true);
  prefs = getPrefs();
  applyReaderStyle();
  const myToken = ++token;
  current = {
    item, key: item.key, ctrl: null, toc: null, note: '', progress: null,
    marks: getMarks(item.key), kind: item.kind || (detectFormat(item.name) || {}).kind || '',
    onClose: opts.onClose || null,
  };
  applyReaderStyle(); // current 就绪后重算 data-cols（双栏）
  els.reader.hidden = false;
  els.reader.setAttribute('aria-hidden', 'false');
  els.reader.classList.remove('chrome-hidden');
  document.body.classList.add('reading');
  els.title.textContent = item.title || item.name || '未命名';
  els.sub.textContent = '正在打开…';
  els.metaLeft.textContent = '';
  els.percent.textContent = '0%';
  els.slider.value = '0';
  els.slider.disabled = true;
  els.err.hidden = true;
  els.err.innerHTML = '';
  els.host.innerHTML = '';
  els.loading.classList.add('show');
  els.loadingText.textContent = item.source === 'github' ? '正在从 GitHub 读取…' : '正在读取本机文件…';
  updateMarkBtn();
  requestWake();
  try {
    let bytes;
    if (item.source === 'github') {
      // 离线缓存优先：缓存与书架上的文件 sha 一致时直接读本地；网络读取成功后自动写入缓存（可关）
      let cached = null;
      try { cached = await cacheGet(item.key); } catch { cached = null; }
      if (myToken !== token) return;
      const cacheFresh = !!(cached && cached.blob && (!item.sha || !cached.sha || cached.sha === item.sha));
      let fromCache = cacheFresh;
      if (cacheFresh) {
        bytes = new Uint8Array(await cached.blob.arrayBuffer());
        if (myToken !== token) return;
        els.loadingText.textContent = '已从离线缓存读取，正在排版…';
      } else {
        try {
          const buf = await fetchBookBytes(getGH(), item.path, (name) => {
            if (myToken === token) els.loadingText.textContent = `正在从 GitHub 读取（${name}）…`;
          });
          bytes = new Uint8Array(buf);
          if (getPrefs().autoCache !== false && bytes.byteLength <= CACHE_AUTO_MAX) {
            cachePut({ key: item.key, path: item.path, name: item.name, sha: item.sha || '', size: bytes.byteLength, blob: new Blob([bytes]) })
              .then(() => { try { document.dispatchEvent(new CustomEvent('yy:cache')); } catch { /* ignore */ } })
              .catch(() => { /* 缓存失败不影响阅读 */ });
          }
        } catch (e) {
          if (cached && cached.blob) {
            // 网络失败但本机有旧副本（文件已更新过）：退回旧缓存并提示
            bytes = new Uint8Array(await cached.blob.arrayBuffer());
            fromCache = true;
            if (myToken !== token) return;
            toast('网络读取失败，已使用离线缓存（可能不是最新版本）');
          } else {
            throw e;
          }
        }
      }
      if (myToken !== token) return;
      if (fromCache) els.loadingText.textContent = '正在排版…';
    } else {
      bytes = await getLocalBytes(item.id);
      if (myToken !== token) return;
    }
    els.loadingText.textContent = '正在排版…';
    const saved = getProgress(item.key);
    const initial = saved && saved.locator !== undefined ? saved : null;
    const theme = themeOf(prefs.theme);
    const ctx = {
      host: els.host,
      bytes,
      item,
      prefs: { ...prefs },
      theme,
      initial,
      callbacks: cbFor(myToken),
      fontStack: (id) => fontOf(id).stack,
      askPassword: () => promptDialog({ title: '需要密码', message: '这份 PDF 受密码保护，请输入打开密码。', label: '密码', inputType: 'password', placeholder: '输入密码', confirmText: '打开' }),
    };
    let ctrl;
    const kind = current.kind;
    if (kind === 'epub') ctrl = await createEpub(ctx);
    else if (kind === 'pdf') ctrl = await createPdf(ctx);
    else if (kind === 'text') ctrl = await createText(ctx);
    else if (kind === 'doc') ctrl = await createDoc(ctx);
    else if (kind === 'image') ctrl = await createImage(ctx);
    else throw new Error('暂不支持打开这种格式');
    if (myToken !== token || !current) { try { ctrl.destroy(); } catch { /* ignore */ } return; }
    current.ctrl = ctrl;
    // 首次打开阅读器的一次性手势提示
    try {
      if (!localStorage.getItem('yy_reader_tip_seen')) {
        localStorage.setItem('yy_reader_tip_seen', '1');
        toast('点两侧翻页 · 点中间隐藏或显示工具栏', { duration: 3400 });
      }
    } catch { /* ignore */ }
  } catch (e) {
    if (myToken !== token) return;
    showError((e && e.message) || String(e));
  }
}

function showError(msg) {
  els.loading.classList.remove('show');
  els.err.hidden = false;
  els.sub.textContent = '无法打开';
  els.err.innerHTML = '';
  const box = h('div', { class: 'rd-err-box' },
    h('div', { class: 'rd-err-ic', html: icon('info', 30) }),
    h('div', { class: 'rd-err-title', text: '打不开这本书' }),
    h('div', { class: 'rd-err-msg', text: msg }),
    h('button', { class: 'btn primary', type: 'button', text: '返回书架', onclick: () => closeReader() }),
  );
  els.err.appendChild(box);
}

function closeReaderSheets() {
  const list = readerSheets.slice();
  readerSheets = [];
  for (const s of list) { try { s.sheet.close(); } catch { /* ignore */ } }
}

export function closeReader(silent = false) {
  if (!inited) return;
  if (els.reader.hidden && !current) return;
  token++;
  persistSoon.cancel && persistSoon.cancel();
  clearTimeout(seekTimer);
  clearTimeout(idleTimer);
  releaseWake();
  persistNow();
  closeReaderSheets();
  const cur = current;
  current = null;
  if (cur && cur.ctrl) { try { cur.ctrl.destroy(); } catch { /* ignore */ } }
  els.host.innerHTML = '';
  els.reader.hidden = true;
  els.reader.setAttribute('aria-hidden', 'true');
  els.reader.classList.remove('chrome-hidden');
  document.body.classList.remove('reading');
  if (!silent && cur && typeof cur.onClose === 'function') {
    try { cur.onClose(cur.item); } catch { /* ignore */ }
  }
}

export function isReaderOpen() { return !!(inited && els && !els.reader.hidden); }

// ---------- 导航 ----------
function toggleChrome() {
  els.reader.classList.toggle('chrome-hidden');
}
function setChrome(visible) { els.reader.classList.toggle('chrome-hidden', !visible); }

function goNext() { if (current && current.ctrl) { try { current.ctrl.next(); } catch (e) { console.warn(e); } } }
function goPrev() { if (current && current.ctrl) { try { current.ctrl.prev(); } catch (e) { console.warn(e); } } }
function onSwipe(dir) { if (dir > 0) goNext(); else goPrev(); }
function seekTo(p) { if (current && current.ctrl) { try { current.ctrl.goPercent(clamp(p, 0, 1)); } catch (e) { console.warn(e); } } }

// ---------- 阅读器内弹层 ----------
function openReaderSheet(opts, meta = {}) {
  const sheet = openSheet(opts);
  if (sheet && sheet.el) sheet.el.dataset.theme = prefs.theme;
  const rec = { sheet, ...meta };
  readerSheets.push(rec);
  return rec;
}

function showToc() {
  if (!current) return;
  const toc = current.toc;
  const body = h('div', { class: 'toc-body' });
  if (!toc || !toc.length) {
    body.appendChild(h('div', { class: 'sheet-empty' },
      h('div', { class: 'sheet-empty-ic', html: icon('toc', 30) }),
      h('div', { class: 'sheet-empty-t', text: '这本书没有可用的目录' }),
      h('div', { class: 'sheet-empty-s', text: current.kind === 'pdf' ? '文档本身没有书签大纲；可以拖动底部进度条按页码跳转。' : '可以拖动底部进度条按位置跳转。' }),
    ));
  } else {
    const p = current.progress;
    const curLabel = p ? p.label : '';
    const curIdx = p && typeof p.secIndex === 'number' ? p.secIndex : -1;
    const curProg = p && typeof p.secProgress === 'number' ? clamp(p.secProgress, 0, 1) : null;
    toc.forEach((it, i) => {
      const active = curIdx >= 0 ? i === curIdx : it.label === curLabel;
      const showProg = active && curProg != null;
      body.appendChild(h('button', {
        class: `toc-item${active ? ' active' : ''}${showProg ? ' has-prog' : ''}`, type: 'button',
        style: { paddingLeft: `${16 + Math.min(it.depth || 0, 4) * 16}px` },
        onclick: () => { closeTopSheet(); if (current && current.ctrl) current.ctrl.goTo(it.target); },
      },
        h('span', { class: 'toc-row' },
          h('span', { class: 'toc-label', text: it.label }),
          active ? h('span', { class: 'toc-dot' }) : null),
        showProg ? h('span', { class: 'toc-prog', 'aria-hidden': 'true' }, h('i', { style: { width: `${Math.round(curProg * 100)}%` } })) : null));
    });
  }
  openReaderSheet({ title: '目录', subtitle: toc && toc.length ? `共 ${toc.length} 项` : '', body, className: 'toc-sheet' });
}

function showBookmarks() {
  if (!current) return;
  const body = h('div', { class: 'marks-body' });
  const rec = openReaderSheet({ title: '书签', body, className: 'marks-sheet' }, { kind: 'marks', rebuild: () => renderMarks(body) });
  renderMarks(body);
}

function renderMarks(body) {
  if (!current) return;
  body.innerHTML = '';
  const marks = getMarks(current.key);
  current.marks = marks;
  if (!marks.length) {
    body.appendChild(h('div', { class: 'sheet-empty' },
      h('div', { class: 'sheet-empty-ic', html: icon('bookmark', 30) }),
      h('div', { class: 'sheet-empty-t', text: '还没有书签' }),
      h('div', { class: 'sheet-empty-s', text: '点右上角的书签图标，收藏当前页。' }),
    ));
    return;
  }
  const p = current.progress;
  const canAdd = !!(p && !marks.some((m) => sameLoc(m.locator, p.locator)));
  if (p) {
    body.appendChild(h('button', {
      class: 'btn soft block', type: 'button', onclick: () => { toggleBookmark(); },
      html: `${icon('plus', 16)}<span>${canAdd ? '收藏当前位置' : '当前位置已收藏（点击移除）'}</span>`,
    }));
  }
  marks.forEach((m) => {
    const row = h('div', { class: 'mark-row' },
      h('button', { class: 'mark-main', type: 'button', onclick: () => { closeTopSheet(); if (current && current.ctrl) current.ctrl.goLocator(m.locator); } },
        h('div', { class: 'mark-label', text: m.label || '书签' }),
        h('div', { class: 'mark-meta', text: [m.pageText, percentText(m.percent || 0), formatRelTime(m.createdAt)].filter(Boolean).join(' · ') }),
      ),
      h('button', { class: 'mark-del', type: 'button', 'aria-label': '删除书签', html: icon('trash', 17), onclick: (e) => { e.stopPropagation(); removeMark(current.key, m.id); current.marks = getMarks(current.key); updateMarkBtn(); renderMarks(body); } }),
    );
    body.appendChild(row);
  });
}

function showSettings() {
  if (!current) return;
  const kind = current.kind;
  const body = h('div', { class: 'rset' });

  // 主题
  const themeRow = h('div', { class: 'rset-themes' });
  const themeBtns = [];
  THEMES.forEach((t) => {
    const b = h('button', { class: 'rset-theme', type: 'button', 'aria-label': t.name, onclick: () => changePrefs({ theme: t.id }) },
      h('span', { class: 'rset-swatch', style: { background: t.bg, borderColor: t.id === 'paper' ? 'rgba(0,0,0,.14)' : 'transparent' } }, h('i', { style: { background: t.ink } })),
      h('span', { class: 'rset-theme-name', text: t.name }),
    );
    themeBtns.push([t.id, b]);
    themeRow.appendChild(b);
  });
  body.appendChild(h('div', { class: 'rset-label', text: '主题' }));
  body.appendChild(themeRow);

  // 字号
  const fsVal = h('span', { class: 'rset-val', text: String(prefs.fontSize) });
  const fsRange = h('input', { class: 'rset-range', type: 'range', min: '14', max: '32', step: '1', value: String(prefs.fontSize), 'aria-label': '字号' });
  fsRange.addEventListener('input', () => { const v = clamp(Number(fsRange.value) || 18, 14, 32); fsVal.textContent = String(v); changePrefs({ fontSize: v }); });
  body.appendChild(h('div', { class: 'rset-row' },
    h('span', { class: 'rset-label inline', text: '字号' }),
    h('button', { class: 'rset-step', type: 'button', 'aria-label': '减小字号', onclick: () => { const v = clamp(prefs.fontSize - 1, 14, 32); fsRange.value = String(v); fsVal.textContent = String(v); changePrefs({ fontSize: v }); } }, 'A-'),
    fsRange,
    fsVal,
    h('button', { class: 'rset-step', type: 'button', 'aria-label': '增大字号', onclick: () => { const v = clamp(prefs.fontSize + 1, 14, 32); fsRange.value = String(v); fsVal.textContent = String(v); changePrefs({ fontSize: v }); } }, 'A+'),
  ));

  if (kind === 'epub' || kind === 'text' || kind === 'doc') {
    // 行距
    const lhRow = h('div', { class: 'rset-chips' });
    const lhOpts = [[1.4, '紧凑'], [1.6, '适中'], [1.8, '舒适'], [2.0, '宽松']];
    const lhBtns = lhOpts.map(([v, label]) => {
      const b = h('button', { class: 'chip', type: 'button', text: label, dataset: { v: String(v) }, onclick: () => { changePrefs({ lineHeight: v }); syncChips(); } });
      lhRow.appendChild(b);
      return b;
    });
    // 字体
    const fontRow = h('div', { class: 'rset-chips' });
    const fontBtns = FONTS.map((f) => {
      const b = h('button', { class: 'chip', type: 'button', text: f.name, dataset: { id: f.id }, onclick: () => { changePrefs({ font: f.id }); syncChips(); } });
      fontRow.appendChild(b);
      return b;
    });
    // 排版流
    const flowRow = h('div', { class: 'rset-chips' });
    const flowBtns = [['paginated', '翻页'], ['scrolled', '滚动']].map(([v, label]) => {
      const b = h('button', { class: 'chip', type: 'button', text: label, dataset: { v }, onclick: () => { changePrefs({ flow: v }); syncChips(); } });
      flowRow.appendChild(b);
      return b;
    });
    // 分栏（仅桌面版式 · 翻页模式，TXT / EPUB 适用）
    let colsLabel = null, colsRow = null;
    const colsBtns = [];
    if (kind === 'epub' || kind === 'text') {
      colsLabel = h('div', { class: 'rset-label', text: '分栏（桌面版式 · 翻页模式）' });
      colsRow = h('div', { class: 'rset-chips' });
      [[1, '单栏'], [2, '双栏']].forEach(([v, label]) => {
        const b = h('button', { class: 'chip', type: 'button', text: label, dataset: { v: String(v) }, onclick: () => { changePrefs({ columns: v }); syncChips(); } });
        colsRow.appendChild(b);
        colsBtns.push([v, b]);
      });
    }
    function syncChips() {
      lhBtns.forEach((b) => b.classList.toggle('active', Math.abs(Number(b.dataset.v) - prefs.lineHeight) < 0.01));
      fontBtns.forEach((b) => b.classList.toggle('active', b.dataset.id === prefs.font));
      flowBtns.forEach((b) => b.classList.toggle('active', b.dataset.v === prefs.flow));
      colsBtns.forEach(([v, b]) => b.classList.toggle('active', Number(v) === Number(prefs.columns)));
      if (colsLabel) {
        const show = isDesktopLayout() && prefs.flow === 'paginated';
        colsLabel.hidden = !show;
        colsRow.hidden = !show;
      }
    }
    syncChips();
    body.appendChild(h('div', { class: 'rset-label', text: '行距' }));
    body.appendChild(lhRow);
    body.appendChild(h('div', { class: 'rset-label', text: '字体（PDF 与图片不受影响）' }));
    body.appendChild(fontRow);
    if (kind === 'epub' || kind === 'text') {
      body.appendChild(h('div', { class: 'rset-label', text: '排版方式' }));
      body.appendChild(flowRow);
      body.appendChild(colsLabel);
      body.appendChild(colsRow);
    }
  }

  if (kind === 'pdf') {
    const zVal = h('span', { class: 'rset-val', text: Math.round(prefs.pdfZoom * 100) + '%' });
    const clampZ = (z) => Math.round(clamp(z, 0.5, 3) * 10) / 10;
    const setZ = (z) => { const v = clampZ(z); zVal.textContent = Math.round(v * 100) + '%'; changePrefs({ pdfZoom: v }); };
    body.appendChild(h('div', { class: 'rset-label', text: '页面缩放' }));
    body.appendChild(h('div', { class: 'rset-row' },
      h('button', { class: 'rset-step', type: 'button', 'aria-label': '缩小', onclick: () => setZ(prefs.pdfZoom - 0.1) }, '−'),
      h('button', { class: 'rset-step wide', type: 'button', text: '适合宽度', onclick: () => setZ(1) }),
      zVal,
      h('button', { class: 'rset-step', type: 'button', 'aria-label': '放大', onclick: () => setZ(prefs.pdfZoom + 0.1) }, '＋'),
    ));
  }

  if (kind === 'image') {
    body.appendChild(h('div', { class: 'ui-hint', text: '图片会按屏幕宽度自适应显示，背景跟随主题。' }));
  }

  function changePrefs(patch) {
    prefs = setPrefs(patch);
    applyReaderStyle();
    themeBtns.forEach(([id, b]) => b.classList.toggle('active', id === prefs.theme));
    if (current && current.ctrl) {
      try { Promise.resolve(current.ctrl.applyPrefs({ ...prefs }, themeOf(prefs.theme))).catch((e) => console.warn(e)); } catch (e) { console.warn(e); }
    }
  }
  themeBtns.forEach(([id, b]) => b.classList.toggle('active', id === prefs.theme));
  openReaderSheet({ title: '阅读界面', body, className: 'rd-set-sheet' });
}

// 供 app 在书架刷新后清理（例如书被删除）
export function refreshMarksFor(key) { if (current && current.key === key) current.marks = getMarks(key); }
