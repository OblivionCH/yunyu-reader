// 云屿读书 · 书架与设置（应用入口）
import {
  detectFormat, bookTitle, formatBytes, formatRelTime, percentText, coverPalette, extOf,
  sanitizeName, withSameExt, joinPath, dirname, basename, uniqueName, clamp,
} from './core.js';
import { h, icon, brandMark } from './util.js';
import {
  getGH, setGH, normalizeGH, getPrefs, setPrefs, THEMES, LAYOUTS, resolveLayout, DESKTOP_MIN_WIDTH,
  getProgress, recentProgress, removeProgress, removeAllMarks, migrateKey,
  getShelfCache, setShelfCache,
} from './store.js';
import * as GH from './github.js';
import { listLocal, importLocal, updateLocal, deleteLocalMany } from './locallib.js';
import { actionSheet, confirmDialog, promptDialog, infoDialog, chooseFolderDialog, loadingOverlay, toast } from './ui.js';
import { openBook } from './reader.js';

const APP_VERSION = '0.1.1';
const REPO_URL = 'https://github.com/OblivionCH/yunyu-reader';

const state = {
  tab: 'shelf',
  local: [],
  gh: [],
  ghStatus: 'idle',
  ghError: '',
  ghCacheTs: 0,
  ghTruncated: false,
  ghFromCache: false,
  source: 'all',
  folder: 'all',
  query: '',
  managing: false,
  selected: new Set(),
  localError: '',
};

let els = {};
let ghPromise = null;
let settingsStatus = null; // { kind: 'ok'|'warn'|'err'|'info', text }
let setUi = {};
let urlLayout = null; // 网址参数 ?layout= 的临时覆盖（不写入偏好）

// ---------- 界面版式 ----------
function layoutPref() { return urlLayout || getPrefs().layout; }

function layoutName(id) { return (LAYOUTS.find((l) => l.id === id) || LAYOUTS[0]).name; }

/** 按偏好 + 视口宽度决定生效版式，写到 <html data-layout="phone|desktop">，CSS 与阅读器都读它 */
function applyLayout() {
  const pref = layoutPref();
  const eff = resolveLayout(pref);
  const root = document.documentElement;
  root.dataset.layout = eff;
  root.dataset.layoutPref = pref;
  updateLayoutUi();
  try { document.dispatchEvent(new CustomEvent('yy:layout', { detail: { layout: eff, pref } })); } catch { /* ignore */ }
  return eff;
}

function setLayoutPref(v) {
  if (!LAYOUTS.some((l) => l.id === v)) return;
  urlLayout = null;
  setPrefs({ layout: v });
  applyLayout();
  const eff = document.documentElement.dataset.layout;
  toast(`界面版式：${layoutName(v)}${v === 'auto' ? `（当前为${eff === 'desktop' ? '桌面' : '手机'}版式）` : ''}`);
}

function updateLayoutUi() {
  const pref = layoutPref();
  const eff = document.documentElement.dataset.layout || resolveLayout(pref);
  if (els.sideLayout) {
    const t = els.sideLayout.querySelector('#side-layout-text');
    if (t) t.textContent = `版式：${layoutName(pref)}`;
    els.sideLayout.title = `当前生效：${eff === 'desktop' ? '桌面版式' : '手机版式'}（点击切换）`;
  }
  if (setUi.layoutBtns) setUi.layoutBtns.forEach(([id, b]) => b.classList.toggle('active', id === pref));
  if (setUi.layoutNow) {
    setUi.layoutNow.textContent = `当前生效：${eff === 'desktop' ? '桌面版式' : '手机版式'}${urlLayout ? `（由网址参数 ?layout=${urlLayout} 指定，未写入偏好）` : ''}`;
  }
}

async function openLayoutSheet() {
  const pref = layoutPref();
  const eff = document.documentElement.dataset.layout || resolveLayout(pref);
  const choice = await actionSheet({
    title: '界面版式',
    subtitle: `当前生效：${eff === 'desktop' ? '桌面版式' : '手机版式'}（偏好：${layoutName(pref)}）`,
    actions: LAYOUTS.map((l) => ({ label: l.name, icon: l.id === 'desktop' ? 'book' : l.id === 'phone' ? 'info' : 'sliders', value: l.id, hint: l.hint })),
  });
  if (choice && choice !== pref) setLayoutPref(choice);
}

// ---------- 数据映射 ----------
function toBookFromGh(it) {
  return {
    key: 'gh:' + it.path, source: 'github', path: it.path, folder: it.folder || '', name: it.name,
    title: bookTitle(it.name), format: it.format, kind: it.kind, label: it.label, supported: it.supported,
    note: it.note || '', size: it.size || 0, sha: it.sha || '',
  };
}
function toBookFromLocal(m) {
  const info = detectFormat(m.name) || {};
  return {
    key: 'local:' + m.id, source: 'local', id: m.id, path: m.name, folder: m.folder || '', name: m.name,
    title: m.title || bookTitle(m.name), format: m.format || info.format, kind: m.kind || info.kind || 'text',
    label: m.label || info.label || '', supported: true, size: m.size || 0, addedAt: m.addedAt || 0, updatedAt: m.updatedAt || 0,
  };
}
function allBooks() { return [...state.gh, ...state.local]; }
function findBook(key) { return allBooks().find((b) => b.key === key) || null; }

function filteredBooks() {
  const q = state.query.trim().toLowerCase();
  const list = allBooks().filter((b) => {
    if (state.source !== 'all' && b.source !== state.source) return false;
    if (state.folder !== 'all' && (b.folder || '') !== state.folder) return false;
    if (q && !`${b.title} ${b.name} ${b.folder || ''}`.toLowerCase().includes(q)) return false;
    return true;
  });
  return list.sort((a, b) => (a.folder || '').localeCompare(b.folder || '', 'zh-Hans-CN') || a.title.localeCompare(b.title, 'zh-Hans-CN'));
}

function foldersForChips() {
  const set = new Set();
  for (const b of allBooks()) {
    if (state.source !== 'all' && b.source !== state.source) continue;
    if (b.folder) set.add(b.folder);
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
}

// ---------- 初始化 ----------
function cacheEls() {
  const ids = ['app', 'view-shelf', 'view-settings', 'btn-refresh', 'btn-goto-settings', 'brand-icon', 'brand-sub', 'gh-banner', 'continue-card',
    'source-chips', 'folder-chips', 'search-input', 'search-clear', 'search-ic', 'shelf-stat', 'book-grid', 'shelf-empty',
    'fab-add', 'manage-bar', 'm-select-all', 'm-move', 'm-delete', 'm-done', 'tabbar', 'settings-page',
    'file-local', 'file-folder', 'file-upload', 'manage-count',
    'side-nav', 'side-brand-icon', 'side-bsub', 'side-tab-shelf', 'side-tab-settings', 'side-sources', 'side-folders', 'side-refresh', 'side-layout'];
  for (const id of ids) els[id.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = document.getElementById(id);
}

function injectIcons() {
  els.brandIcon.innerHTML = brandMark(34);
  const sb = document.getElementById('settings-brand-icon');
  if (sb) sb.innerHTML = brandMark(30);
  if (els.sideBrandIcon) els.sideBrandIcon.innerHTML = brandMark(34);
  els.btnRefresh.innerHTML = icon('refresh', 20);
  els.btnGotoSettings.innerHTML = icon('sliders', 20);
  els.searchIc.innerHTML = icon('search', 18);
  els.searchClear.innerHTML = icon('x', 16);
  els.fabAdd.innerHTML = icon('plus', 26);
  const tabs = els.tabbar.querySelectorAll('.tab');
  tabs[0].innerHTML = icon('book', 21) + '<span>书架</span>';
  tabs[1].innerHTML = icon('sliders', 21) + '<span>设置</span>';
  if (els.sideTabShelf) {
    els.sideTabShelf.innerHTML = icon('book', 20) + '<span>书架</span><span class="side-n" id="side-n-shelf">0</span>';
    els.sideTabSettings.innerHTML = icon('sliders', 20) + '<span>设置</span>';
    els.sideRefresh.innerHTML = icon('refresh', 18) + '<span>刷新书库</span>';
    els.sideLayout.innerHTML = icon('sliders', 18) + '<span id="side-layout-text">版式：自动</span>';
  }
}

function wireEvents() {
  els.tabbar.addEventListener('click', (e) => {
    const t = e.target.closest('.tab');
    if (t) switchTab(t.dataset.tab);
  });
  if (els.sideNav) {
    els.sideNav.addEventListener('click', (e) => {
      const tab = e.target.closest('[data-tab]');
      if (tab) { switchTab(tab.dataset.tab); return; }
      if (e.target.closest('#side-refresh')) { if (state.ghStatus !== 'loading') refreshGH(); return; }
      if (e.target.closest('#side-layout')) { openLayoutSheet(); return; }
    });
  }
  // 自动版式：窗口跨过桌面断点时重算
  try {
    const mq = window.matchMedia(`(min-width: ${DESKTOP_MIN_WIDTH}px)`);
    const onChange = () => { if (layoutPref() === 'auto') applyLayout(); };
    if (mq.addEventListener) mq.addEventListener('change', onChange); else if (mq.addListener) mq.addListener(onChange);
  } catch { /* ignore */ }
  els.btnGotoSettings.addEventListener('click', () => switchTab('settings'));
  els.btnRefresh.addEventListener('click', () => { if (state.ghStatus === 'loading') return; refreshGH(); });
  els.fabAdd.addEventListener('click', () => showAddSheet());

  els.searchInput.addEventListener('input', () => {
    state.query = els.searchInput.value;
    els.searchClear.hidden = !state.query;
    renderGrid();
    renderStat();
  });
  els.searchClear.addEventListener('click', () => {
    state.query = ''; els.searchInput.value = ''; els.searchClear.hidden = true;
    renderGrid(); renderStat(); els.searchInput.focus();
  });

  els.mSelectAll.addEventListener('click', () => {
    const list = filteredBooks();
    const allSel = list.length > 0 && list.every((b) => state.selected.has(b.key));
    if (allSel) state.selected.clear(); else list.forEach((b) => state.selected.add(b.key));
    renderGrid(); renderManageBar();
  });
  els.mMove.addEventListener('click', () => {
    const books = allBooks().filter((b) => state.selected.has(b.key));
    if (books.length) moveBooks(books);
  });
  els.mDelete.addEventListener('click', () => {
    const books = allBooks().filter((b) => state.selected.has(b.key));
    if (books.length) deleteBooks(books);
  });
  els.mDone.addEventListener('click', () => {
    state.managing = false; state.selected.clear();
    renderGrid(); renderManageBar(); renderStat();
  });

  els.fileLocal.addEventListener('change', onLocalFilesPicked);
  els.fileFolder.addEventListener('change', onFolderPicked);
  els.fileUpload.addEventListener('change', onUploadFilesPicked);

  window.addEventListener('beforeunload', () => { /* 进度已在翻页时持久化 */ });
}

async function boot() {
  // 网址参数 ?layout=auto|phone|desktop：本次会话临时覆盖偏好（E2E / 截图 / 演示用），不写入 localStorage
  try {
    const q = new URLSearchParams(location.search).get('layout');
    if (q && LAYOUTS.some((l) => l.id === q)) urlLayout = q;
  } catch { /* ignore */ }
  cacheEls();
  injectIcons();
  applyLayout();
  wireEvents();
  buildSettings();
  renderTabs();

  const cache = getShelfCache();
  if (cache && Array.isArray(cache.items)) {
    state.gh = cache.items.map(toBookFromGh);
    state.ghCacheTs = cache.ts || 0;
    state.ghFromCache = true;
  }
  await reloadLocal();
  renderAll();
  updateSettingsLive();

  if (navigator.storage && navigator.storage.persist) { navigator.storage.persist().catch(() => {}); }
  refreshGH();

  // 调试 / 自动化测试入口
  window.YY = {
    state, refreshGH, openBook, allBooks, filteredBooks, switchTab, reloadLocal, renderAll,
    applyLayout, setLayoutPref, layout: () => ({ pref: layoutPref(), effective: document.documentElement.dataset.layout }),
  };
}

async function reloadLocal() {
  try {
    const list = await listLocal();
    state.local = list.map(toBookFromLocal);
    state.localError = '';
  } catch (e) {
    state.local = [];
    state.localError = (e && e.message) || '本机书架读取失败';
  }
}

// ---------- GitHub 书库 ----------
function refreshGH({ silent = false } = {}) {
  if (ghPromise) return ghPromise;
  state.ghStatus = 'loading';
  if (!silent) { renderBanner(); renderRefreshBtn(); }
  ghPromise = (async () => {
    try {
      const cfg = getGH();
      if (!cfg.owner || !cfg.repo) throw new Error('还没有配置 GitHub 仓库');
      const { items, truncated } = await GH.listShelf(cfg);
      state.gh = items.map(toBookFromGh);
      state.ghStatus = 'ok';
      state.ghError = '';
      state.ghTruncated = truncated;
      state.ghCacheTs = Date.now();
      state.ghFromCache = false;
      setShelfCache(items);
    } catch (e) {
      state.ghStatus = 'error';
      state.ghError = (e && e.message) || '读取 GitHub 书库失败';
    } finally {
      ghPromise = null;
      if (state.folder !== 'all' && !foldersForChips().includes(state.folder)) state.folder = 'all';
      renderAll();
      updateSettingsLive();
    }
  })();
  return ghPromise;
}

async function refreshAfterChange() {
  await reloadLocal();
  await refreshGH({ silent: true });
  renderAll();
  updateSettingsLive();
}

// ---------- 渲染：书架 ----------
function renderAll() {
  renderBanner();
  renderContinue();
  renderControls();
  renderStat();
  renderGrid();
  renderManageBar();
  renderRefreshBtn();
  renderTabs();
}

function brandSubText() {
  return state.tab === 'settings' ? '设置与书库连接' : (allBooks().length ? `${allBooks().length} 本书 · ${state.gh.length} 本在 GitHub` : '我的随身书架');
}

function renderTabs() {
  els.app.classList.toggle('tab-settings', state.tab === 'settings');
  els.app.classList.toggle('managing', state.managing && state.tab === 'shelf');
  els.viewShelf.classList.toggle('active', state.tab === 'shelf');
  els.viewSettings.classList.toggle('active', state.tab === 'settings');
  els.tabbar.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === state.tab));
  const sub = brandSubText();
  els.brandSub.textContent = sub;
  if (els.sideBsub) els.sideBsub.textContent = sub;
  renderSide();
}

// 桌面侧栏：导航 + 来源筛选 + 目录列表（与主区共用同一份 state）
function renderSide() {
  if (!els.sideNav) return;
  els.sideTabShelf.classList.toggle('active', state.tab === 'shelf');
  els.sideTabSettings.classList.toggle('active', state.tab === 'settings');
  const n = els.sideTabShelf.querySelector('.side-n');
  if (n) n.textContent = String(allBooks().length);

  // 来源
  els.sideSources.innerHTML = '';
  const srcDefs = [['all', '全部', allBooks().length], ['github', 'GitHub 书库', state.gh.length], ['local', '本机书架', state.local.length]];
  srcDefs.forEach(([id, label, count]) => {
    els.sideSources.appendChild(h('button', {
      class: `side-item side-filter ${state.source === id ? 'active' : ''}`, type: 'button', dataset: { source: id },
      onclick: () => setSource(id),
    }, h('span', { text: label }), h('span', { class: 'side-n', text: String(count) })));
  });

  // 目录
  els.sideFolders.innerHTML = '';
  const folders = foldersForChips();
  if (state.folder !== 'all' && !folders.includes(state.folder)) state.folder = 'all';
  const countOf = (f) => allBooks().filter((b) => (state.source === 'all' || b.source === state.source) && (b.folder || '') === f).length;
  const totalShown = allBooks().filter((b) => state.source === 'all' || b.source === state.source).length;
  els.sideFolders.appendChild(h('button', {
    class: `side-item side-filter ${state.folder === 'all' ? 'active' : ''}`, type: 'button',
    onclick: () => setFolder('all'),
  }, h('span', { text: '全部目录' }), h('span', { class: 'side-n', text: String(totalShown) })));
  if (!folders.length) {
    els.sideFolders.appendChild(h('div', { class: 'side-empty', text: '还没有子目录' }));
  } else {
    folders.forEach((f) => {
      const depth = f.split('/').length - 1;
      const b = h('button', {
        class: `side-item side-filter ${state.folder === f ? 'active' : ''}`, type: 'button', title: f,
        style: { paddingLeft: `${10 + depth * 14}px` }, onclick: () => setFolder(f),
      }, h('span', { class: 'side-folder-name', text: f }), h('span', { class: 'side-n', text: String(countOf(f)) }));
      els.sideFolders.appendChild(b);
    });
  }
  updateLayoutUi();
}

function setSource(v) {
  state.source = v;
  if (v === 'all') state.folder = 'all';
  renderControls(); renderSide(); renderStat(); renderGrid();
}
function setFolder(v) {
  state.folder = v;
  renderControls(); renderSide(); renderStat(); renderGrid();
}

function switchTab(tab) {
  if (tab !== 'shelf' && state.managing) { state.managing = false; state.selected.clear(); renderGrid(); renderManageBar(); }
  state.tab = tab;
  renderTabs();
  if (tab === 'settings') updateSettingsLive();
  else renderAll();
  try { window.scrollTo(0, 0); els.viewShelf.querySelector('.page') && (els.viewShelf.querySelector('.page').scrollTop = 0); } catch { /* ignore */ }
}

function renderRefreshBtn() {
  els.btnRefresh.classList.toggle('spin', state.ghStatus === 'loading');
  els.btnRefresh.disabled = state.ghStatus === 'loading';
}

function renderBanner() {
  const box = els.ghBanner;
  box.innerHTML = '';
  if (state.ghStatus === 'error') {
    const cached = state.gh.length > 0 && state.ghFromCache;
    box.appendChild(h('div', { class: 'banner err' },
      h('span', { class: 'banner-ic', html: icon('wifi_off', 18) }),
      h('div', { class: 'banner-body' },
        h('div', { class: 'banner-title', text: 'GitHub 书库读取失败' }),
        h('div', { class: 'banner-text', text: state.ghError + (cached ? `（当前显示 ${formatRelTime(state.ghCacheTs)} 的缓存）` : '') }),
      ),
      h('div', { class: 'banner-actions' },
        h('button', { class: 'link-btn', type: 'button', text: '重试', onclick: () => { if (state.ghStatus !== 'loading') refreshGH(); } }),
        h('button', { class: 'link-btn', type: 'button', text: '去设置', onclick: () => switchTab('settings') }),
      ),
    ));
  } else if (state.ghTruncated) {
    box.appendChild(h('div', { class: 'banner warn' },
      h('span', { class: 'banner-ic', html: icon('info', 18) }),
      h('div', { class: 'banner-body' }, h('div', { class: 'banner-text', text: '仓库文件太多，GitHub 返回的目录列表被截断，部分书可能没有显示。' })),
    ));
  } else if (state.localError) {
    box.appendChild(h('div', { class: 'banner err' },
      h('span', { class: 'banner-ic', html: icon('info', 18) }),
      h('div', { class: 'banner-body' }, h('div', { class: 'banner-text', text: state.localError })),
    ));
  }
}

function latestReading() {
  for (const r of recentProgress(40)) {
    const b = findBook(r.key);
    if (b && b.supported !== false) return { book: b, prog: r };
  }
  return null;
}

function renderContinue() {
  const box = els.continueCard;
  box.innerHTML = '';
  const last = latestReading();
  if (!last) return;
  const { book, prog } = last;
  const pct = clamp(Number(prog.percent) || 0, 0, 1);
  const card = h('button', { class: 'cont-card', type: 'button', onclick: () => openFromShelf(book), 'aria-label': `继续阅读 ${book.title}` },
    h('div', { class: 'cont-cover' }, coverEl(book, { mini: true })),
    h('div', { class: 'cont-info' },
      h('div', { class: 'cont-kicker', text: '继续阅读' }),
      h('div', { class: 'cont-title', text: book.title }),
      h('div', { class: 'cont-sub', text: [prog.label, prog.pageText, `已读 ${percentText(pct)}`].filter(Boolean).join(' · ') }),
      h('div', { class: 'cont-bar' }, h('i', { style: { width: `${Math.round(pct * 100)}%` } })),
    ),
    h('span', { class: 'cont-go' }, '继续', h('span', { html: icon('chevron-right', 16) })),
  );
  box.appendChild(card);
}

function chip(label, active, count, onclick, key) {
  return h('button', { class: `chip ${active ? 'active' : ''}`, type: 'button', dataset: { key: key || '' }, onclick },
    h('span', { text: label }), count != null ? h('span', { class: 'chip-n', text: String(count) }) : null);
}

function renderControls() {
  // 来源
  const sc = els.sourceChips;
  sc.innerHTML = '';
  const ghCount = state.gh.length, localCount = state.local.length;
  sc.appendChild(chip('全部', state.source === 'all', ghCount + localCount, () => setSource('all'), 'all'));
  sc.appendChild(chip('GitHub', state.source === 'github', ghCount, () => setSource('github'), 'github'));
  sc.appendChild(chip('本机', state.source === 'local', localCount, () => setSource('local'), 'local'));
  // 目录
  const fc = els.folderChips;
  fc.innerHTML = '';
  const folders = foldersForChips();
  if (state.folder !== 'all' && !folders.includes(state.folder)) state.folder = 'all';
  if (!folders.length) { fc.hidden = true; return; }
  fc.hidden = false;
  fc.appendChild(chip('全部目录', state.folder === 'all', null, () => setFolder('all'), 'all'));
  folders.forEach((f) => {
    const short = f.includes('/') ? f.split('/').pop() : f;
    const b = chip(short, state.folder === f, null, () => setFolder(state.folder === f ? 'all' : f), f);
    b.title = f;
    fc.appendChild(b);
  });
}

function renderStat() {
  const total = allBooks().length, list = filteredBooks().length;
  const gh = state.gh.length, local = state.local.length;
  let text;
  if (state.managing) text = `已选 ${state.selected.size} 本 · 点封面勾选`;
  else if (state.ghStatus === 'loading' && total === 0) text = '正在同步 GitHub 书库…';
  else text = `共 ${total} 本 · GitHub ${gh} · 本机 ${local}${list !== total ? ` · 当前显示 ${list} 本` : ''}`;
  els.shelfStat.innerHTML = '';
  els.shelfStat.appendChild(h('span', { class: 'stat-text', text }));
  els.shelfStat.appendChild(h('button', {
    class: 'link-btn strong', type: 'button', text: state.managing ? '完成' : '管理',
    disabled: total === 0 ? '' : null,
    onclick: () => {
      if (total === 0) return;
      state.managing = !state.managing;
      state.selected.clear();
      renderTabs(); renderStat(); renderGrid(); renderManageBar();
    },
  }));
}

function coverEl(book, { mini = false } = {}) {
  const pal = coverPalette(book.title + '|' + book.name);
  const len = (book.title || '').length;
  const sizeCls = len <= 4 ? 's' : len <= 9 ? 'm' : 'l';
  return h('div', { class: `cover ${mini ? 'mini' : ''} size-${sizeCls}`, style: { background: `linear-gradient(155deg, ${pal.from}, ${pal.to})` }, 'aria-hidden': 'true' },
    h('i', { class: 'cover-spine' }),
    h('div', { class: 'cover-title', text: book.title }),
    h('div', { class: 'cover-foot' },
      h('span', { class: 'cover-fmt', text: book.label || (book.format || '').toUpperCase() }),
    ),
  );
}

function bookCard(book) {
  const prog = getProgress(book.key);
  const selected = state.selected.has(book.key);
  const pending = book.supported === false;
  const card = h('div', {
    class: `book ${selected ? 'sel' : ''} ${state.managing ? 'managing' : ''} ${pending ? 'pending' : ''}`,
    dataset: { key: book.key }, role: 'button', tabindex: '0', 'aria-label': `${book.title}${pending ? '（暂不支持）' : ''}`,
  },
    h('div', { class: 'book-cover-wrap' },
      coverEl(book),
      h('span', { class: `src-dot ${book.source}`, text: book.source === 'github' ? 'GH' : '本', title: book.source === 'github' ? 'GitHub 书库' : '本机书架' }),
      pending ? h('span', { class: 'badge-pending', text: '待支持' }) : null,
      prog && !pending ? h('span', { class: 'book-prog', title: `已读 ${percentText(prog.percent)}` }, h('i', { style: { width: `${Math.round(clamp(Number(prog.percent) || 0, 0, 1) * 100)}%` } })) : null,
      state.managing
        ? h('span', { class: 'book-check', html: icon('check', 14) })
        : h('button', { class: 'book-more', type: 'button', 'aria-label': `${book.title} 的更多操作`, html: icon('more', 18), onclick: (e) => { e.stopPropagation(); openBookMenu(book); } }),
    ),
    h('div', { class: 'book-title', text: book.title }),
    h('div', { class: 'book-meta', text: `${book.label || ''}${book.size ? ' · ' + formatBytes(book.size) : ''}` }),
  );
  card.addEventListener('click', () => onBookTap(book));
  card.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onBookTap(book); } });
  return card;
}

function renderGrid() {
  const grid = els.bookGrid;
  const empty = els.shelfEmpty;
  grid.innerHTML = '';
  empty.innerHTML = '';
  const list = filteredBooks();
  const total = allBooks().length;

  if (!list.length) {
    grid.hidden = true;
    empty.hidden = false;
    if (state.ghStatus === 'loading' && total === 0) {
      empty.appendChild(h('div', { class: 'empty' }, h('div', { class: 'spinner dark' }), h('div', { class: 'empty-t', text: '正在同步 GitHub 书库…' })));
    } else if (total === 0) {
      empty.appendChild(h('div', { class: 'empty' },
        h('div', { class: 'empty-ic', html: icon('book', 34) }),
        h('div', { class: 'empty-t', text: state.ghStatus === 'error' ? '书架还是空的' : '书架还空着' }),
        h('div', { class: 'empty-s', text: '可以把本机文件导入到本机书架，或上传到 GitHub 仓库的 books/ 目录；任何放在 books/ 里的书都会自动出现在这里。' }),
        h('div', { class: 'empty-actions' },
          h('button', { class: 'btn primary', type: 'button', html: icon('import', 17) + '<span>导入本机文件</span>', onclick: () => els.fileLocal.click() }),
          h('button', { class: 'btn soft', type: 'button', html: icon('cloud-up', 17) + '<span>上传到 GitHub</span>', onclick: () => pickUploadFiles() }),
        ),
      ));
    } else {
      empty.appendChild(h('div', { class: 'empty' },
        h('div', { class: 'empty-ic', html: icon('search', 32) }),
        h('div', { class: 'empty-t', text: '没有符合条件的书' }),
        h('div', { class: 'empty-s', text: '换个关键词，或清除来源 / 目录筛选。' }),
        h('div', { class: 'empty-actions' }, h('button', { class: 'btn soft', type: 'button', text: '清除筛选', onclick: () => { state.query = ''; els.searchInput.value = ''; els.searchClear.hidden = true; state.source = 'all'; state.folder = 'all'; renderControls(); renderSide(); renderStat(); renderGrid(); } })),
      ));
    }
    return;
  }
  grid.hidden = false;
  empty.hidden = true;
  const frag = document.createDocumentFragment();
  list.forEach((b) => frag.appendChild(bookCard(b)));
  grid.appendChild(frag);
}

function renderManageBar() {
  const show = state.managing && state.tab === 'shelf';
  els.manageBar.hidden = !show;
  els.app.classList.toggle('managing', show);
  if (!show) return;
  const list = filteredBooks();
  const allSel = list.length > 0 && list.every((b) => state.selected.has(b.key));
  els.mSelectAll.textContent = allSel ? '取消全选' : '全选';
  els.manageCount.textContent = `已选 ${state.selected.size} 本`;
  const none = state.selected.size === 0;
  els.mMove.disabled = none;
  els.mDelete.disabled = none;
  els.mMove.classList.toggle('disabled', none);
  els.mDelete.classList.toggle('disabled', none);
}

// ---------- 打开 / 书签 ----------
function openFromShelf(book) {
  if (book.supported === false) {
    infoDialog({ title: `暂不支持 ${book.label || ''}`, message: `${book.note || '这种格式暂不支持打开。'}\n\n文件名：${book.name}`, confirmText: '知道了' });
    return;
  }
  openBook(book, {
    onClose: () => {
      // 关闭阅读器：刷新书架上的进度条与「继续阅读」卡
      renderContinue(); renderGrid(); renderStat();
    },
  });
}

function onBookTap(book) {
  if (state.managing) {
    if (state.selected.has(book.key)) state.selected.delete(book.key); else state.selected.add(book.key);
    renderGrid(); renderManageBar(); renderStat();
    return;
  }
  openFromShelf(book);
}

async function openBookMenu(book) {
  const choice = await actionSheet({
    title: book.title,
    subtitle: `${book.source === 'github' ? 'GitHub 书库' : '本机书架'} · ${book.folder ? book.folder + '/' : '根目录'}${book.name}`,
    actions: [
      { label: book.supported === false ? '查看说明' : '打开阅读', icon: 'book', value: 'open' },
      { label: '重命名', icon: 'edit', value: 'rename' },
      { label: '移动到…', icon: 'move', value: 'move' },
      { label: '删除', icon: 'trash', danger: true, value: 'delete' },
    ],
  });
  if (choice === 'open') openFromShelf(book);
  else if (choice === 'rename') renameBook(book);
  else if (choice === 'move') moveBooks([book]);
  else if (choice === 'delete') deleteBooks([book]);
}

// ---------- 重命名 ----------
async function renameBook(book) {
  const ext = extOf(book.name);
  const base = ext ? book.name.slice(0, -(ext.length + 1)) : book.name;
  const raw = await promptDialog({
    title: '重命名',
    message: `当前名称：${book.name}`,
    label: '新名称',
    value: base,
    suffix: ext ? '.' + ext : '',
    confirmText: '保存',
    hint: ext ? `扩展名 .${ext} 会自动保留` : '',
    validate: (v) => { const r = sanitizeName(withSameExt(v, book.name)); return r.ok ? '' : r.error; },
  });
  if (raw == null) return;
  const newName = sanitizeName(withSameExt(raw, book.name)).name;
  if (newName === book.name) return;
  const loading = loadingOverlay('正在重命名…');
  try {
    if (book.source === 'github') {
      const newRel = joinPath(book.folder, newName);
      if (state.gh.some((b) => b.path === newRel && b.key !== book.key)) throw new Error('同目录下已有同名文件');
      await GH.moveBook(getGH(), book.path, newRel);
      migrateKey(book.key, 'gh:' + newRel, { name: newName, title: bookTitle(newName) });
    } else {
      if (state.local.some((b) => b.id !== book.id && b.folder === book.folder && b.name === newName)) throw new Error('同目录下已有同名文件');
      await updateLocal(book.id, { name: newName });
      migrateKey(book.key, book.key, { name: newName, title: bookTitle(newName) });
    }
    loading.close();
    toast('已重命名');
    await refreshAfterChange();
  } catch (e) {
    loading.close();
    toast((e && e.message) || '重命名失败', { type: 'error', duration: 3600 });
  }
}

// ---------- 移动 ----------
async function moveBooks(books) {
  const ghBooks = books.filter((b) => b.source === 'github');
  const localBooks = books.filter((b) => b.source === 'local');
  if (ghBooks.length) {
    const folders = state.gh.map((b) => b.folder);
    const cur = ghBooks.length === 1 ? ghBooks[0].folder : '';
    const target = await chooseFolderDialog({ title: '移动到 GitHub 目录', message: `把 ${ghBooks.length} 本书移动到（可在下方新建目录）：`, folders, current: cur, confirmText: '移动到这里' });
    if (target == null) return;
    await doMoveGH(ghBooks, target);
  }
  if (localBooks.length) {
    const folders = state.local.map((b) => b.folder);
    const cur = localBooks.length === 1 ? localBooks[0].folder : '';
    const target = await chooseFolderDialog({ title: '移动到本机目录', message: `把 ${localBooks.length} 本书移动到（可在下方新建目录）：`, folders, current: cur, confirmText: '移动到这里' });
    if (target == null) return;
    await doMoveLocal(localBooks, target);
  }
}

async function doMoveGH(books, target) {
  const moving = books.filter((b) => (b.folder || '') !== target);
  if (!moving.length) { toast('书已经在目标目录中'); return; }
  const loading = loadingOverlay(`正在移动 0/${moving.length}…`);
  const existing = new Set(state.gh.filter((b) => (b.folder || '') === target).map((b) => b.name));
  let done = 0; const fails = [];
  for (const b of moving) {
    loading.update(`正在移动 ${done + fails.length + 1}/${moving.length}：${b.title}`);
    let name = b.name;
    if (existing.has(name)) name = uniqueName(name, existing);
    const newRel = joinPath(target, name);
    try {
      await GH.moveBook(getGH(), b.path, newRel);
      existing.add(name);
      migrateKey(b.key, 'gh:' + newRel, { folder: target, name, title: bookTitle(name) });
      done++;
    } catch (e) {
      fails.push(`${b.name}：${(e && e.message) || e}`);
      if (e && (e.status === 401 || e.status === 403)) break;
    }
  }
  loading.close();
  if (fails.length) toast(`已移动 ${done} 本，${fails.length} 本失败：${fails[0]}`, { type: 'error', duration: 4200 });
  else toast(`已移动 ${done} 本到「${target || '根目录'}」`);
  await refreshAfterChange();
}

async function doMoveLocal(books, target) {
  const moving = books.filter((b) => (b.folder || '') !== target);
  if (!moving.length) { toast('书已经在目标目录中'); return; }
  const loading = loadingOverlay(`正在移动 0/${moving.length}…`);
  const existing = new Set(state.local.filter((b) => (b.folder || '') === target).map((b) => b.name));
  let done = 0; const fails = [];
  for (const b of moving) {
    let name = b.name;
    if (existing.has(name)) name = uniqueName(name, existing);
    try {
      await updateLocal(b.id, { folder: target, name });
      existing.add(name);
      migrateKey(b.key, b.key, { folder: target, name, title: bookTitle(name) });
      done++;
    } catch (e) { fails.push(`${b.name}：${(e && e.message) || e}`); }
  }
  loading.close();
  if (fails.length) toast(`已移动 ${done} 本，${fails.length} 本失败：${fails[0]}`, { type: 'error', duration: 4200 });
  else toast(`已移动 ${done} 本到「${target || '根目录'}」`);
  await refreshAfterChange();
}

// ---------- 删除 ----------
async function deleteBooks(books) {
  if (!books.length) return;
  const gh = books.filter((b) => b.source === 'github');
  const loc = books.filter((b) => b.source === 'local');
  const parts = [];
  if (gh.length) parts.push(`${gh.length} 本在 GitHub 书库（会在仓库里提交一次删除）`);
  if (loc.length) parts.push(`${loc.length} 本在本机书架`);
  const ok = await confirmDialog({
    title: books.length === 1 ? `删除《${books[0].title}》？` : `删除 ${books.length} 本书？`,
    message: `将删除：${parts.join('；')}。\n对应的阅读进度与书签也会一起清除，删除后无法恢复。`,
    confirmText: '删除', cancelText: '保留', danger: true, iconName: 'trash',
  });
  if (!ok) return;
  const loading = loadingOverlay('正在删除…');
  let done = 0; const fails = [];
  for (const b of gh) {
    loading.update(`正在删除 ${done + fails.length + 1}/${books.length}：${b.title}`);
    try {
      await GH.deleteBook(getGH(), b.path);
      removeProgress(b.key); removeAllMarks(b.key); done++;
    } catch (e) {
      if (e && e.status === 404) { removeProgress(b.key); removeAllMarks(b.key); done++; }
      else { fails.push(`${b.name}：${(e && e.message) || e}`); if (e && (e.status === 401 || e.status === 403)) break; }
    }
  }
  if (loc.length) {
    try {
      await deleteLocalMany(loc.map((b) => b.id));
      for (const b of loc) { removeProgress(b.key); removeAllMarks(b.key); }
      done += loc.length;
    } catch (e) { fails.push(`本机删除失败：${(e && e.message) || e}`); }
  }
  loading.close();
  for (const b of books) state.selected.delete(b.key);
  if (fails.length) toast(`已删除 ${done} 本，${fails.length} 本失败：${fails[0]}`, { type: 'error', duration: 4500 });
  else toast(`已删除 ${done} 本`);
  if (state.managing && state.selected.size === 0) { /* 留在管理模式，方便继续整理 */ }
  await refreshAfterChange();
}

// ---------- 添加 / 导入 / 上传 ----------
async function showAddSheet() {
  const cfg = getGH();
  const choice = await actionSheet({
    title: '添加书籍',
    subtitle: '本机文件保存在当前设备；上传会提交到 GitHub 仓库的书库目录',
    actions: [
      { label: '导入本机文件', icon: 'import', value: 'local', hint: '可选多个文件，存入本机书架' },
      { label: '导入本机文件夹', icon: 'folder-down', value: 'folder', hint: '保留文件夹里的子目录结构' },
      { label: '上传到 GitHub 书库', icon: 'cloud-up', value: 'upload', hint: cfg.token ? `提交到 ${cfg.owner}/${cfg.repo} · ${cfg.dir}/` : '需要先在「设置」填写 GitHub Token' },
    ],
  });
  if (choice === 'local') els.fileLocal.click();
  else if (choice === 'folder') els.fileFolder.click();
  else if (choice === 'upload') pickUploadFiles();
}

async function onLocalFilesPicked(e) {
  const input = e.target;
  const files = Array.from(input.files || []);
  input.value = '';
  if (!files.length) return;
  const folders = state.local.map((b) => b.folder).filter(Boolean);
  const cur = state.folder !== 'all' ? state.folder : '';
  const target = await chooseFolderDialog({
    title: '导入到本机目录',
    message: `将导入 ${files.length} 个文件。选择一个已有目录，或在下方输入新目录名：`,
    folders, current: cur, confirmText: '导入到这里',
  });
  if (target == null) return;
  await doImportLocal(files.map((f) => ({ file: f, name: f.name, folder: target })));
}

async function onFolderPicked(e) {
  const input = e.target;
  const files = Array.from(input.files || []);
  input.value = '';
  if (!files.length) return;
  const entries = files.map((f) => {
    const rel = f.webkitRelativePath || f.name;
    return { file: f, name: basename(rel), folder: dirname(rel) };
  });
  await doImportLocal(entries);
}

async function doImportLocal(entries) {
  const loading = loadingOverlay(`正在导入 ${entries.length} 个文件…`);
  try {
    const res = await importLocal(entries);
    loading.close();
    await reloadLocal();
    if (res.added.length && state.source === 'github') state.source = 'all';
    if (res.skipped.length && res.added.length) {
      const s = res.skipped;
      toast(`已导入 ${res.added.length} 本，跳过 ${s.length} 个：${s.slice(0, 2).map((x) => `${x.name}（${x.reason}）`).join('、')}${s.length > 2 ? ' 等' : ''}`, { duration: 4200 });
    } else if (res.skipped.length && !res.added.length) {
      const s = res.skipped;
      await infoDialog({ title: '没有导入任何文件', message: s.slice(0, 6).map((x) => `· ${x.name}：${x.reason}`).join('\n') + (s.length > 6 ? `\n… 等 ${s.length} 个` : ''), confirmText: '知道了' });
    } else {
      toast(`已导入 ${res.added.length} 本到本机书架`);
    }
    renderAll();
    updateSettingsLive();
  } catch (e) {
    loading.close();
    toast(`导入失败：${(e && e.message) || e}`, { type: 'error', duration: 4200 });
  }
}

function pickUploadFiles() {
  const cfg = getGH();
  if (!cfg.owner || !cfg.repo) { toast('请先在「设置」填写 GitHub 仓库'); switchTab('settings'); return; }
  if (!cfg.token) {
    confirmDialog({
      title: '需要 GitHub Token',
      message: '上传到 GitHub 书库需要先在「设置」里填写 Token（只授权本仓库，权限选 Contents: Read and write）。现在去设置吗？',
      confirmText: '去设置', cancelText: '取消',
    }).then((go) => { if (go) switchTab('settings'); });
    return;
  }
  els.fileUpload.click();
}

async function onUploadFilesPicked(e) {
  const input = e.target;
  const files = Array.from(input.files || []);
  input.value = '';
  if (!files.length) return;
  const cfg = getGH();
  if (!cfg.token) { toast('请先在「设置」填写 GitHub Token'); switchTab('settings'); return; }
  const folders = state.gh.map((b) => b.folder).filter(Boolean);
  const cur = state.folder !== 'all' ? state.folder : '';
  const target = await chooseFolderDialog({
    title: '上传到 GitHub 目录',
    message: `将把 ${files.length} 个文件提交到 ${cfg.owner}/${cfg.repo} 的 ${cfg.dir}/ 目录。选择已有目录或在下方输入新目录：`,
    folders, current: cur, confirmText: '上传到这里',
  });
  if (target == null) return;
  await doUpload(files, target);
}

async function doUpload(files, target) {
  const cfg = getGH();
  const loading = loadingOverlay('准备上传…');
  const existing = new Set(state.gh.filter((b) => (b.folder || '') === target).map((b) => b.name));
  let done = 0; const fails = []; const skipped = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const info = detectFormat(f.name);
    if (!info) { skipped.push(`${f.name}（不支持的格式）`); continue; }
    if (!info.supported) { skipped.push(`${f.name}（${info.note || '暂不支持的格式'}）`); continue; }
    if (f.size > 95 * 1024 * 1024) { skipped.push(`${f.name}（超过 95 MB 限制）`); continue; }
    const safe = sanitizeName(f.name);
    if (!safe.ok) { skipped.push(`${f.name}（${safe.error}）`); continue; }
    let name = safe.name;
    if (existing.has(name)) name = uniqueName(name, existing);
    loading.update(`正在上传 ${i + 1}/${files.length}：${name}`);
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      await GH.uploadBook(cfg, joinPath(target, name), bytes, { message: `上传 ${joinPath(target, name)}` });
      existing.add(name); done++;
    } catch (err) {
      fails.push(`${f.name}：${(err && err.message) || err}`);
      if (err && (err.status === 401 || err.status === 403)) break;
    }
  }
  loading.close();
  const bits = [];
  if (done) bits.push(`已上传 ${done} 本到 ${cfg.dir}/${target || ''}`);
  if (skipped.length) bits.push(`跳过 ${skipped.length} 个：${skipped.slice(0, 2).join('、')}${skipped.length > 2 ? ' 等' : ''}`);
  if (fails.length) bits.push(`失败 ${fails.length} 个：${fails.slice(0, 1).join('')}${fails.length > 1 ? ' 等' : ''}`);
  if (!bits.length) bits.push('没有可上传的文件');
  toast(bits.join('；'), { type: fails.length ? 'error' : 'info', duration: 4800 });
  if (done) {
    if (state.source === 'local') state.source = 'all';
    if (state.folder !== 'all' && state.folder !== target) state.folder = target || 'all';
  }
  await refreshAfterChange();
}

// ---------- 设置页 ----------
function buildSettings() {
  const page = els.settingsPage;
  page.innerHTML = '';
  const cfg = getGH();
  let prefs = getPrefs();

  // ---- GitHub 书库 ----
  const ownerIn = inputEl('text', cfg.owner, '例如 OblivionCH');
  const repoIn = inputEl('text', cfg.repo, '例如 yunyu-reader');
  const branchIn = inputEl('text', cfg.branch, 'main');
  const dirIn = inputEl('text', cfg.dir, 'books');
  const tokenIn = inputEl('password', cfg.token, 'github_pat_… 或 ghp_…（只保存在本机）');
  tokenIn.classList.add('mono');
  const eyeBtn = h('button', { class: 'in-eye', type: 'button', 'aria-label': '显示或隐藏 Token', html: icon('eye', 18) });
  eyeBtn.addEventListener('click', () => {
    const show = tokenIn.type === 'password';
    tokenIn.type = show ? 'text' : 'password';
    eyeBtn.innerHTML = icon(show ? 'eye-off' : 'eye', 18);
  });
  const statusEl = h('div', { class: 'set-status', id: 'set-status' });
  const metaEl = h('div', { class: 'set-meta', id: 'set-sync-meta' });
  const saveBtn = h('button', { class: 'btn primary', type: 'button', html: icon('check', 17) + '<span>保存并测试连接</span>' });
  const openBtn = h('button', { class: 'btn soft', type: 'button', html: icon('link', 16) + '<span>在 GitHub 打开书库</span>' });
  openBtn.addEventListener('click', () => {
    const c = normalizeGH({ owner: ownerIn.value, repo: repoIn.value, branch: branchIn.value, dir: dirIn.value });
    if (!c.owner || !c.repo) { toast('请先填写仓库所有者与仓库名'); return; }
    window.open(GH.repoWebUrl(c), '_blank', 'noopener');
  });

  async function saveAndTest() {
    const next = normalizeGH({ owner: ownerIn.value, repo: repoIn.value, branch: branchIn.value || 'main', dir: dirIn.value || 'books', token: tokenIn.value });
    if (!next.owner || !next.repo) { settingsStatus = { kind: 'err', text: '请填写仓库所有者与仓库名' }; renderSettingsStatus(); return; }
    if (/[\s]/.test(next.owner) || /[\s]/.test(next.repo)) { settingsStatus = { kind: 'err', text: '所有者与仓库名不能包含空格' }; renderSettingsStatus(); return; }
    setGH(next);
    ownerIn.value = next.owner; repoIn.value = next.repo; branchIn.value = next.branch; dirIn.value = next.dir; tokenIn.value = next.token;
    settingsStatus = { kind: 'info', text: '正在测试连接…' };
    renderSettingsStatus();
    saveBtn.disabled = true;
    try {
      const info = await GH.getRepoInfo(next);
      const { items } = await GH.listShelf(next);
      const canWrite = !!(next.token && info.canPush);
      let perm;
      if (!next.token) perm = '只读（未填 Token，可读书架；改名/移动/删除/上传不可用）';
      else if (info.canPush) perm = '可读写';
      else perm = '只读（Token 没有该仓库的写入权限）';
      settingsStatus = { kind: next.token && info.canPush ? 'ok' : 'warn', text: `连接正常：${info.fullName}${info.private ? '（私有仓库）' : '（公开仓库）'} · ${perm} · 书库里 ${items.length} 本书` };
      state.gh = items.map(toBookFromGh);
      state.ghStatus = 'ok'; state.ghError = ''; state.ghCacheTs = Date.now(); state.ghFromCache = false; state.ghTruncated = false;
      setShelfCache(items);
      renderAll();
    } catch (e) {
      settingsStatus = { kind: 'err', text: (e && e.message) || '连接失败' };
      state.ghStatus = 'error'; state.ghError = settingsStatus.text;
      renderBanner(); renderRefreshBtn();
    } finally {
      saveBtn.disabled = false;
      renderSettingsStatus();
      updateSettingsLive();
    }
  }
  saveBtn.addEventListener('click', saveAndTest);
  tokenIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveAndTest(); });

  page.appendChild(h('section', { class: 'card set-card' },
    h('div', { class: 'ctitle' }, 'GitHub 书库', h('small', { text: '书单目录 · 不打包进软件' })),
    h('p', { class: 'set-desc', text: '书都放在仓库的专用目录里：文件在哪个子目录，书就归在哪个目录。公开仓库不填 Token 也能读书架；上传、重命名、移动、删除需要 Token。' }),
    h('div', { class: 'set-grid' },
      field('仓库所有者', ownerIn), field('仓库名', repoIn),
      field('分支', branchIn), field('书库目录', dirIn),
    ),
    field('GitHub Token（可选）', h('div', { class: 'in-wrap' }, tokenIn, eyeBtn)),
    h('p', { class: 'set-hint' }, '建议用 Fine-grained Token：只勾选本仓库，权限只需 Contents: Read and write。Token 仅保存在本机；换设备或清站点数据后需重填。 ', h('a', { href: 'https://github.com/settings/tokens?type=beta', target: '_blank', rel: 'noopener', text: '去 GitHub 创建 →' })),
    h('div', { class: 'set-actions' }, saveBtn, openBtn),
    statusEl, metaEl,
  ));

  // ---- 界面版式 ----
  const layoutRow = h('div', { class: 'rset-chips layout-chips', id: 'set-layout-chips' });
  const layoutBtns = LAYOUTS.map((l) => {
    const b = h('button', { class: 'chip', type: 'button', text: l.name, dataset: { v: l.id }, title: l.hint, onclick: () => setLayoutPref(l.id) });
    layoutRow.appendChild(b);
    return [l.id, b];
  });
  const layoutNow = h('div', { class: 'set-meta', id: 'set-layout-now' });
  page.appendChild(h('section', { class: 'card set-card' },
    h('div', { class: 'ctitle' }, '界面版式', h('small', { text: '一套代码 · 三种形态' })),
    h('p', { class: 'set-desc', text: '自动：窄屏（手机 / APK）用手机版式，宽屏（≥1024px）用桌面版式。手机版式在电脑上以手机框显示，便于测试手机 H5；桌面版式带左侧栏、多列书架和更宽的阅读区（翻页时可选双栏）。两种版式共用同一份本机书架、进度与书签。' }),
    layoutRow,
    layoutNow,
  ));

  // ---- 默认阅读偏好 ----
  const themeRow = h('div', { class: 'rset-themes settings-themes' });
  const themeBtns = THEMES.map((t) => {
    const b = h('button', { class: 'rset-theme', type: 'button', onclick: () => { prefs = setPrefs({ theme: t.id }); syncPrefsUi(); } },
      h('span', { class: 'rset-swatch', style: { background: t.bg, borderColor: t.id === 'paper' ? 'rgba(0,0,0,.14)' : 'transparent' } }, h('i', { style: { background: t.ink } })),
      h('span', { class: 'rset-theme-name', text: t.name }),
    );
    themeRow.appendChild(b);
    return [t.id, b];
  });
  const fsVal = h('span', { class: 'rset-val', text: String(prefs.fontSize) });
  const fsMinus = h('button', { class: 'rset-step', type: 'button', text: 'A-' });
  const fsPlus = h('button', { class: 'rset-step', type: 'button', text: 'A+' });
  fsMinus.addEventListener('click', () => { prefs = setPrefs({ fontSize: clamp(prefs.fontSize - 1, 14, 32) }); syncPrefsUi(); });
  fsPlus.addEventListener('click', () => { prefs = setPrefs({ fontSize: clamp(prefs.fontSize + 1, 14, 32) }); syncPrefsUi(); });
  const flowRow = h('div', { class: 'rset-chips' });
  const flowBtns = [['paginated', '翻页'], ['scrolled', '滚动']].map(([v, label]) => {
    const b = h('button', { class: 'chip', type: 'button', text: label, dataset: { v }, onclick: () => { prefs = setPrefs({ flow: v }); syncPrefsUi(); } });
    flowRow.appendChild(b);
    return [v, b];
  });
  function syncPrefsUi() {
    themeBtns.forEach(([id, b]) => b.classList.toggle('active', id === prefs.theme));
    fsVal.textContent = String(prefs.fontSize);
    flowBtns.forEach(([v, b]) => b.classList.toggle('active', v === prefs.flow));
  }
  syncPrefsUi();
  page.appendChild(h('section', { class: 'card set-card' },
    h('div', { class: 'ctitle' }, '默认阅读偏好', h('small', { text: '阅读时可在「界面」里随时调整' })),
    h('div', { class: 'rset-label', text: '主题' }), themeRow,
    h('div', { class: 'rset-row' }, h('span', { class: 'rset-label inline', text: '字号' }), fsMinus, fsVal, fsPlus),
    h('div', { class: 'rset-label', text: 'TXT / EPUB 默认排版方式' }), flowRow,
  ));

  // ---- 存储 ----
  const storageEl = h('div', { class: 'set-storage', id: 'set-storage' });
  page.appendChild(h('section', { class: 'card set-card' },
    h('div', { class: 'ctitle' }, '存储说明', h('small', { text: '本机数据只在这台设备' })),
    storageEl,
    h('p', { class: 'set-hint', text: '清理浏览器站点数据会同时清空本机书架、阅读进度与书签（GitHub 书库不受影响）。落成 APK 后本机书会改存到应用专属目录。' }),
  ));

  // ---- 关于 ----
  page.appendChild(h('section', { class: 'card set-card about-card' },
    h('div', { class: 'about-row' },
      h('div', { class: 'about-logo', html: brandMark(44) }),
      h('div', null,
        h('div', { class: 'about-name', text: '云屿读书' }),
        h('div', { class: 'about-ver', text: `v${APP_VERSION} · H5 预览版` }),
      ),
    ),
    h('p', { class: 'set-desc', text: '只做「读」这件事的阅读器：书库在 GitHub，书本不随安装包分发，也能读本机文件。' }),
    h('p', { class: 'set-hint' }, '代码与书库：', h('a', { href: REPO_URL, target: '_blank', rel: 'noopener', text: 'github.com/OblivionCH/yunyu-reader' })),
    h('p', { class: 'set-hint', text: 'APK 打包、应用内检查更新与云屿软件中心上架将在后续阶段接入。' }),
  ));

  setUi = { statusEl, metaEl, storageEl, syncPrefsUi, layoutBtns, layoutNow };
  renderSettingsStatus();
  updateSettingsLive();
  updateLayoutUi();
}

function inputEl(type, value, placeholder) {
  return h('input', { class: 'ui-input', type, value: value || '', placeholder: placeholder || '', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
}
function field(label, node) {
  return h('label', { class: 'set-field' }, h('span', { class: 'ui-label', text: label }), node);
}

function renderSettingsStatus() {
  if (!setUi.statusEl) return;
  const el = setUi.statusEl;
  el.innerHTML = '';
  if (!settingsStatus) { el.hidden = true; return; }
  el.hidden = false;
  el.className = `set-status ${settingsStatus.kind}`;
  el.appendChild(h('span', { class: 'set-status-dot' }));
  el.appendChild(h('span', { text: settingsStatus.text }));
}

async function updateSettingsLive() {
  if (!setUi.metaEl) return;
  if (state.ghStatus === 'loading') setUi.metaEl.textContent = '正在同步书架…';
  else if (state.ghStatus === 'error') setUi.metaEl.textContent = `最近同步失败：${state.ghError}`;
  else if (state.ghCacheTs) setUi.metaEl.textContent = `最近同步：${formatRelTime(state.ghCacheTs)} · 书库 ${state.gh.length} 本${state.ghFromCache ? '（缓存）' : ''}`;
  else setUi.metaEl.textContent = '尚未同步';
  try {
    const size = state.local.reduce((s, b) => s + (b.size || 0), 0);
    let est = '';
    try {
      if (navigator.storage && navigator.storage.estimate) {
        const e = await navigator.storage.estimate();
        if (e && e.usage != null) est = ` · 站点已用约 ${formatBytes(e.usage)}`;
      }
    } catch { /* ignore */ }
    setUi.storageEl.innerHTML = '';
    const rows = [
      ['本机书架', `${state.local.length} 本${size ? ' · ' + formatBytes(size) : ''}`],
      ['本机书存放位置', '浏览器 IndexedDB（后续 APK 为应用专属目录）'],
      ['GitHub 书库', `${getGH().owner}/${getGH().repo} · ${getGH().dir}/`],
      ['阅读进度与书签', 'localStorage（仅本机）'],
    ];
    if (est) rows.push(['站点数据', est.replace(' · ', '')]);
    rows.forEach(([k, v]) => setUi.storageEl.appendChild(h('div', { class: 'kv' }, h('span', { class: 'kv-k', text: k }), h('span', { class: 'kv-v', text: v }))));
  } catch { /* ignore */ }
}

boot().catch((e) => {
  console.error('boot failed', e);
  const box = document.getElementById('gh-banner');
  if (box) box.innerHTML = `<div class="banner err"><div class="banner-body"><div class="banner-title">页面初始化失败</div><div class="banner-text">${String((e && e.message) || e)}</div></div></div>`;
});
