// 云屿读书 · 书架与设置（应用入口）
import {
  detectFormat, bookTitle, formatBytes, formatRelTime, percentText, coverPalette, coverVariant, extOf,
  sanitizeName, withSameExt, joinPath, dirname, basename, uniqueName, clamp, isValidSpace,
  isValidUser, sameUser, personalDir, gitBlobSha, classifyDest, registryHas,
  parseTree, MSG_ROOT,
} from './core.js';
import { h, icon, brandMark, isNativeShell, openExternal, mirrorGithub, sleep } from './util.js';
import {
  getGH, setGH, normalizeGH, getPrefs, setPrefs, THEMES, LAYOUTS, resolveLayout, DESKTOP_MIN_WIDTH,
  getProgress, recentProgress, removeProgress, removeAllMarks, migrateKey,
  getShelfCache, setShelfCache, getSyncCfg, setSyncCfg, getSyncStatus,
  getUser, setUser, getRegistryCache, setRegistryCache, getMsgCache, setMsgCache,
  setBuiltinToken, hasBuiltinToken, getBuiltinToken, hasCustomToken,
  getHiddenKeys, setHiddenKeys,
} from './store.js';
import * as GH from './github.js';
import {
  listLocal, importLocal, updateLocal, deleteLocalMany, getLocalBytes,
  cacheGet, cachePut, cacheDelete, cacheKeys, cacheStats, cacheClear, cacheMove,
} from './locallib.js';
import { syncNow, initSync, onSyncChange, statePath } from './sync.js';
import { listOps, undoOp, opMessage } from './history.js';
import { loadMessages, sendShare, visibleMessages, unreadCount, markRead, resolveSharedBook, msgPath } from './messages.js';
import { actionSheet, confirmDialog, promptDialog, infoDialog, chooseFolderDialog, loadingOverlay, toast, openSheet, hasOpenSheet, closeTopSheet } from './ui.js';
import { openBook, closeReader, isReaderOpen } from './reader.js';

const APP_VERSION = '1.0.2';
const REPO_URL = 'https://github.com/OblivionCH/yunyu-reader';
const IS_NATIVE = isNativeShell(); // Capacitor 原生壳（APK）为 true；H5 / 预览 / E2E 为 false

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
  cachedKeys: new Set(),
  user: '',
  registry: { version: 1, users: {} },
  msgFiles: [],
  msgs: {},
  readMsgs: new Set(),
  userSkipped: false,
  hidden: new Set(), // 只在这台设备隐藏的书（key 列表，持久化在 yy_reader_hidden）
};

let els = {};
let ghPromise = null;
let settingsStatus = null; // { kind: 'ok'|'warn'|'err'|'info', text }
let setUi = {};
let urlLayout = null; // 网址参数 ?layout= 的临时覆盖（不写入偏好）
let msgSheetOpen = false;
let msgPollTimer = 0;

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
  const personal = !!it.personal;
  return {
    key: 'gh:' + it.path, source: 'github', personal,
    path: it.path, dir: it.dir != null ? it.dir : (it.folder || ''), folder: it.folder || '', name: it.name,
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
function visibleBooks() { return allBooks().filter((b) => !state.hidden.has(b.key)); }

/** 来源筛选：github = 公用书库；mine = 我的上传区；local = 本机；all = 全部 */
function matchSource(b, src) {
  if (src === 'all') return true;
  if (src === 'github') return b.source === 'github' && !b.personal;
  if (src === 'mine') return b.source === 'github' && !!b.personal;
  return b.source === src;
}

function filteredBooks() {
  const q = state.query.trim().toLowerCase();
  const list = visibleBooks().filter((b) => {
    if (!matchSource(b, state.source)) return false;
    if (state.folder !== 'all' && (b.folder || '') !== state.folder) return false;
    if (q && !`${b.title} ${b.name} ${b.folder || ''}`.toLowerCase().includes(q)) return false;
    return true;
  });
  return list.sort((a, b) => (a.folder || '').localeCompare(b.folder || '', 'zh-Hans-CN') || a.title.localeCompare(b.title, 'zh-Hans-CN'));
}

function foldersForChips() {
  const set = new Set();
  for (const b of visibleBooks()) {
    if (!matchSource(b, state.source)) continue;
    if (b.folder) set.add(b.folder);
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
}

// ---------- 初始化 ----------
function cacheEls() {
  const ids = ['app', 'view-shelf', 'view-settings', 'btn-refresh', 'btn-msgs', 'brand-icon', 'brand-sub', 'gh-banner', 'continue-card',
    'source-chips', 'folder-chips', 'search-input', 'search-clear', 'search-ic', 'shelf-stat', 'book-grid', 'shelf-empty',
    'fab-add', 'manage-bar', 'm-select-all', 'm-publish', 'm-sync', 'm-move', 'm-delete', 'm-done', 'tabbar', 'settings-page',
    'file-local', 'file-folder', 'file-upload', 'manage-count',
    'side-nav', 'side-brand-icon', 'side-bsub', 'side-tab-shelf', 'side-tab-settings', 'side-msgs', 'side-history', 'side-sources', 'side-folders', 'side-refresh', 'side-layout'];
  for (const id of ids) els[id.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = document.getElementById(id);
}

function injectIcons() {
  els.brandIcon.innerHTML = brandMark(34);
  const sb = document.getElementById('settings-brand-icon');
  if (sb) sb.innerHTML = brandMark(30);
  if (els.sideBrandIcon) els.sideBrandIcon.innerHTML = brandMark(34);
  els.btnRefresh.innerHTML = icon('refresh', 20);
  if (els.btnMsgs) els.btnMsgs.innerHTML = icon('mail', 20) + '<span class="dot-badge" id="msg-dot" hidden></span>';
  els.searchIc.innerHTML = icon('search', 18);
  els.searchClear.innerHTML = icon('x', 16);
  els.fabAdd.innerHTML = icon('plus', 26);
  const tabs = els.tabbar.querySelectorAll('.tab');
  tabs[0].innerHTML = icon('book', 21) + '<span>书架</span>';
  tabs[1].innerHTML = icon('sliders', 21) + '<span>设置</span>';
  if (els.sideTabShelf) {
    els.sideTabShelf.innerHTML = icon('book', 20) + '<span>书架</span><span class="side-n" id="side-n-shelf">0</span>';
    els.sideTabSettings.innerHTML = icon('sliders', 20) + '<span>设置</span>';
    if (els.sideMsgs) els.sideMsgs.innerHTML = icon('mail', 20) + '<span>消息</span><span class="side-n hot" id="side-msg-n" hidden>0</span>';
    if (els.sideHistory) els.sideHistory.innerHTML = icon('history', 18) + '<span>操作记录</span>';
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
      if (e.target.closest('#side-msgs')) { openMsgsSheet(); return; }
      if (e.target.closest('#side-history')) { openHistorySheet(); return; }
    });
  }
  if (els.btnMsgs) els.btnMsgs.addEventListener('click', () => openMsgsSheet());
  if (els.mPublish) els.mPublish.addEventListener('click', () => {
    const books = allBooks().filter((b) => state.selected.has(b.key));
    if (books.length) publishBooks(books);
  });
  // 自动版式：窗口跨过桌面断点时重算
  try {
    const mq = window.matchMedia(`(min-width: ${DESKTOP_MIN_WIDTH}px)`);
    const onChange = () => { if (layoutPref() === 'auto') applyLayout(); };
    if (mq.addEventListener) mq.addEventListener('change', onChange); else if (mq.addListener) mq.addListener(onChange);
  } catch { /* ignore */ }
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
  if (els.mSync) els.mSync.addEventListener('click', () => {
    const books = allBooks().filter((b) => state.selected.has(b.key) && b.source === 'local');
    if (books.length) syncLocalBooks(books);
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

// 内置默认 Token（仅 APK / Capacitor 原生壳）：
// 打包时把本地 web/js/local-token.js（已 .gitignore，不提交公开仓库）放进 web/js；
// 公开 H5 与本机 H5 预览不加载（不暴露凭据、也不影响无 Token 的测试与只读流程）。
async function loadBuiltinToken() {
  try {
    if (!IS_NATIVE) return;
    const mod = await import('./local-token.js');
    if (mod && mod.BUILTIN_GH_TOKEN) setBuiltinToken(mod.BUILTIN_GH_TOKEN);
  } catch { /* 没有 local-token.js 或加载失败 → 回退为手填 Token */ }
}

// ---------- Android 返回键：先关弹层，再退阅读器，再回书架，最后才退出 ----------
function getNativeApp() {
  const c = window.Capacitor;
  return (c && c.Plugins && c.Plugins.App) || null;
}
function handleBack() {
  if (hasOpenSheet()) { closeTopSheet(); return; }
  if (isReaderOpen()) { closeReader(); return; }
  if (state.tab !== 'shelf') { switchTab('shelf'); return; }
  if (state.managing) {
    state.managing = false; state.selected.clear();
    renderGrid(); renderManageBar(); renderStat();
    return;
  }
  const app = getNativeApp();
  if (app && typeof app.exitApp === 'function') { try { app.exitApp(); } catch { /* ignore */ } }
}
function setupNativeShell() {
  if (!IS_NATIVE) return;
  const app = getNativeApp();
  if (app && typeof app.addListener === 'function') {
    try { app.addListener('backButton', () => handleBack()); } catch { /* 没有 App 插件时忽略 */ }
  }
  // 外链统一交给系统浏览器，避免在 WebView 内打开 GitHub
  document.addEventListener('click', (e) => {
    const a = e.target && e.target.closest && e.target.closest('a[href]');
    if (!a) return;
    const href = a.getAttribute('href') || '';
    if (!/^https?:\/\//i.test(href)) return;
    e.preventDefault();
    openExternal(href);
  });
}

async function boot() {
  await loadBuiltinToken();
  // 网址参数 ?layout=auto|phone|desktop：本次会话临时覆盖偏好（E2E / 截图 / 演示用），不写入 localStorage
  try {
    const q = new URLSearchParams(location.search).get('layout');
    if (q && LAYOUTS.some((l) => l.id === q)) urlLayout = q;
  } catch { /* ignore */ }
  cacheEls();
  injectIcons();
  applyLayout();
  wireEvents();
  setupNativeShell();
  buildSettings();
  renderTabs();

  // 用户、注册表与本机隐藏列表缓存
  state.user = getUser();
  state.registry = getRegistryCache();
  state.hidden = new Set(getHiddenKeys());
  try { state.readMsgs = new Set(getMsgCache().read); } catch { state.readMsgs = new Set(); }
  try { state.userSkipped = sessionStorage.getItem('yy_onboard_skipped') === '1'; } catch { state.userSkipped = false; }

  initSync();
  onSyncChange(() => {
    updateSyncUi();
    if (state.tab === 'shelf' && !state.managing) { renderContinue(); renderGrid(); }
    updateSettingsLive();
  });
  document.addEventListener('yy:cache', () => { refreshCacheKeys(); });

  const cache = getShelfCache();
  if (cache && Array.isArray(cache.items)) {
    state.gh = cache.items.map(toBookFromGh);
    state.ghCacheTs = cache.ts || 0;
    state.ghFromCache = true;
  }
  try { state.cachedKeys = new Set(await cacheKeys()); } catch { state.cachedKeys = new Set(); }
  await reloadLocal();
  renderAll();
  updateSettingsLive();

  if (navigator.storage && navigator.storage.persist) { navigator.storage.persist().catch(() => {}); }
  refreshGH();
  maybeOnboard();
  // 启动后自动拉取一次云端进度（有 Token 且同步开启时）
  if (getSyncCfg().enabled && getGH().token) {
    setTimeout(() => { syncNow().catch(() => {}); }, 700);
  }
  // 用户名已设置但还没写进仓库注册表（例如先离线设置、后填 Token）→ 自动补注册并查重
  if (getGH().token) {
    setTimeout(() => { ensureUserRegistered().catch(() => {}); }, 1600);
  }
  // 分享消息轮询：有 Token 且页面可见时每 60 秒刷新一次书架与消息（无推送，纯 GitHub 方案的边界）
  if (msgPollTimer) clearInterval(msgPollTimer);
  msgPollTimer = setInterval(() => {
    if (document.visibilityState === 'visible' && getGH().token && !ghPromise) refreshGH({ silent: true });
  }, 60000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && getGH().token && !ghPromise) refreshGH({ silent: true });
  });

  // 调试 / 自动化测试入口
  window.YY = {
    state, refreshGH, openBook, allBooks, filteredBooks, switchTab, reloadLocal, renderAll,
    native: IS_NATIVE, back: handleBack,
    applyLayout, setLayoutPref, layout: () => ({ pref: layoutPref(), effective: document.documentElement.dataset.layout }),
    sync: { now: () => syncNow(), status: getSyncStatus, cfg: getSyncCfg, setCfg: (p) => setSyncCfg(p), path: statePath },
    cache: {
      keys: () => Array.from(state.cachedKeys),
      stats: () => cacheStats(),
      put: (rec) => cachePut(rec),
      delete: (key) => cacheDelete(key),
      clear: () => cacheClear(),
      get: (key) => cacheGet(key),
    },
    user: {
      get: () => state.user,
      open: (opts) => openUserDialog(opts || {}),
      registry: () => state.registry,
      refreshRegistry: () => refreshRegistry(),
      claim: (name, oldName) => GH.claimUser(getGH(), name, { oldName }),
    },
    history: {
      list: (opts) => listOps(getGH(), opts || {}),
      undo: (sha) => undoOp(getGH(), sha, state.user),
      open: () => openHistorySheet(),
    },
    msgs: {
      list: () => visibleMessages(state.user),
      unread: () => unreadCount(state.user),
      send: (opts) => sendShare(opts),
      open: () => openMsgsSheet(),
      refresh: () => refreshGH({ silent: true }),
    },
    publish: (books) => publishBooks(books),
  };
  // 更新模块等通用脚本通过 window.U.toast / confirm 弹提示与确认框
  window.U = { toast, confirm: confirmDialog, info: infoDialog };
  // 应用内更新（APK 接入 updater.js 后挂在 window.Updater；H5 下也加载，用于检查 APK 版本）
  try {
    if (window.Updater && typeof window.Updater.init === 'function') window.Updater.init();
  } catch { /* 更新模块失败不影响阅读 */ }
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
function refreshGH({ silent = false, force = false, expectHead = '' } = {}) {
  if (ghPromise) {
    if (!force) return ghPromise;
    // 强制刷新：先等上一次（可能读到提交前旧数据的）请求结束，再重新发起
    return ghPromise.catch(() => {}).then(() => refreshGH({ silent, force: true, expectHead }));
  }
  state.ghStatus = 'loading';
  if (!silent) { renderBanner(); renderRefreshBtn(); }
  ghPromise = (async () => {
    try {
      const cfg = getGH();
      if (!cfg.owner || !cfg.repo) throw new Error('还没有配置 GitHub 仓库');
      let shelf = await GH.listShelf(cfg, { user: state.user });
      // 刚提交完的一瞬间，GitHub 目录树接口偶尔会短暂返回旧数据：给出期望的分支头提交 SHA 校验并重试（最长约 14 秒）
      for (let i = 1; expectHead && shelf.headSha && shelf.headSha !== expectHead && i <= 8; i++) {
        await sleep(400 * i);
        shelf = await GH.listShelf(cfg, { user: state.user });
      }
      const { items, truncated, msgFiles } = shelf;
      state.gh = items.map(toBookFromGh);
      state.ghStatus = 'ok';
      state.ghError = '';
      state.ghTruncated = truncated;
      state.ghCacheTs = Date.now();
      state.ghFromCache = false;
      state.msgFiles = msgFiles || [];
      setShelfCache(items);
      await refreshMessages();
      refreshRegistry().catch(() => {});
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

async function refreshAfterChange({ expectHead = '' } = {}) {
  await reloadLocal();
  await refreshGH({ silent: true, force: true, expectHead });
  await refreshCacheKeys(false);
  renderAll();
  updateSettingsLive();
}

async function refreshCacheKeys(redraw = true) {
  try { state.cachedKeys = new Set(await cacheKeys()); } catch { /* ignore */ }
  if (redraw) { renderGrid(); updateSettingsLive(); }
}

// ---------- 用户：首次引导 / 注册表 / 改名 ----------
async function refreshRegistry() {
  const cfg = getGH();
  if (!cfg.owner || !cfg.repo) return state.registry;
  const reg = await GH.readRegistry(cfg);
  state.registry = reg;
  setRegistryCache(reg);
  renderUserUi();
  return reg;
}

/** 用户名已设置但仓库注册表里没有（例如先离线设置、后填 Token）：自动补注册并查重 */
async function ensureUserRegistered() {
  const cfg = getGH();
  const user = state.user;
  if (!user || !cfg.token) return;
  try {
    const reg = await GH.readRegistry(cfg);
    state.registry = reg;
    setRegistryCache(reg);
    renderUserUi();
    if (registryHas(reg, user)) return;
    const res = await GH.claimUser(cfg, user);
    state.registry = res.registry;
    setRegistryCache(res.registry);
    renderUserUi();
  } catch (e) {
    if (e && e.kind === 'taken') toast(`用户名「${user}」已被仓库里的其他人占用，请到「设置 → 用户」改一个名字`, { type: 'error', duration: 4800 });
  }
}

function maybeOnboard() {
  if (getUser()) return;
  try { if (sessionStorage.getItem('yy_onboard_skipped') === '1') return; } catch { /* ignore */ }
  setTimeout(() => {
    if (getUser() || hasOpenSheet()) return;
    openUserDialog({ firstRun: true });
  }, 380);
}

/** 用户名设置 / 修改弹窗（首次引导也用它）。resolve(true) 表示已保存 */
function openUserDialog({ firstRun = false } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (val) => { if (done) return; done = true; resolve(val); s.close(); };
    const input = h('input', { class: 'ui-input', type: 'text', id: 'user-name-input', value: state.user || '', placeholder: '例如 小明', maxlength: '24', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
    const err = h('div', { class: 'ui-field-err', id: 'user-name-err' });
    const okBtn = h('button', { class: 'btn primary', type: 'button', id: 'user-name-ok', text: firstRun ? '开始使用' : '保存' });
    const skipBtn = h('button', { class: 'btn ghost', type: 'button', id: 'user-name-skip', text: firstRun ? '稍后再说' : '取消' });
    const submit = async () => {
      const raw = input.value.trim();
      if (!isValidUser(raw)) { err.textContent = '用户名需 2–24 个字符，可用中英文、数字、_ 和 -，且不能以 _ 开头'; input.focus(); return; }
      if (raw === state.user) { finish(false); return; }
      err.textContent = '';
      okBtn.disabled = true; skipBtn.disabled = true;
      const cfg = getGH();
      const old = state.user;
      try {
        if (cfg.token) {
          okBtn.textContent = '正在校验…';
          const res = await GH.claimUser(cfg, raw, { oldName: old || undefined });
          state.registry = res.registry;
          setRegistryCache(res.registry);
          // 改名：本机里旧个人目录下的进度 / 书签 / 离线缓存跟着迁移
          if (old && old !== raw) {
            const oldPrefix = personalDir(old) + '/';
            const newPrefix = personalDir(raw) + '/';
            for (const b of state.gh.filter((x) => x.personal && x.path.startsWith(oldPrefix))) {
              const np = newPrefix + b.path.slice(oldPrefix.length);
              migrateKey(b.key, 'gh:' + np, {});
              await cacheMove(b.key, 'gh:' + np).catch(() => {});
              if (state.hidden.delete(b.key)) { state.hidden.add('gh:' + np); setHiddenKeys(Array.from(state.hidden)); }
            }
          }
          const prevSpace = getSyncCfg().space;
          setUser(raw);
          state.user = raw;
          // 首次设置：把旧的同步空间（默认 default 或旧空间名）的进度归到新用户名下
          if (!old && prevSpace && !sameUser(prevSpace, raw)) {
            try {
              const oldFile = await GH.readTextFileAt(cfg, statePath(prevSpace), cfg.branch);
              if (oldFile) {
                const go = await confirmDialog({
                  title: '迁移旧的同步进度？',
                  message: `检测到旧的同步文件 ${statePath(prevSpace)}，要把它归到「${raw}」名下吗？`,
                  confirmText: '迁移', cancelText: '不迁移',
                });
                if (go) {
                  const mv = await GH.moveRepoFile(cfg, statePath(prevSpace), statePath(raw), { message: `迁移同步空间：${prevSpace} → ${raw}` });
                  if (mv && mv.exists) toast(`目标 ${statePath(raw)} 已存在，未覆盖旧进度`);
                  else if (mv && mv.commit) toast(`已迁移同步进度：${statePath(raw)}`);
                }
              }
            } catch { /* 迁移失败不影响用户名保存 */ }
          }
          finish(true);
          toast(old ? `用户名已改为「${raw}」` : `欢迎，${raw}！`);
          if (res.movedFiles || res.movedState) toast(`已迁移个人上传区 ${res.movedFiles} 个文件${res.movedState ? ' 与同步进度' : ''}`);
          if (old) toast('其他设备请也在设置里改成新名字，才能继续同步');
          await refreshAfterChange({ expectHead: res.commit });
          if (cfg.token && getSyncCfg().enabled) syncNow().catch(() => {});
        } else {
          setUser(raw);
          state.user = raw;
          finish(true);
          toast('已保存用户名（填写 Token 后会自动注册到仓库并查重）');
          await refreshAfterChange();
        }
      } catch (e) {
        okBtn.disabled = false; skipBtn.disabled = false; okBtn.textContent = firstRun ? '开始使用' : '保存';
        err.textContent = (e && e.message) || '保存失败';
      }
    };
    okBtn.addEventListener('click', submit);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
    input.addEventListener('input', () => { err.textContent = ''; });
    skipBtn.addEventListener('click', () => {
      if (firstRun) { try { sessionStorage.setItem('yy_onboard_skipped', '1'); } catch { /* ignore */ } }
      finish(false);
    });
    const body = h('div', { class: 'ui-dialog user-dialog' },
      h('div', { class: 'ui-dialog-msg', text: firstRun
        ? '先取个名字吧：它会用来保存你上传的书、同步阅读进度，也是分享时的署名。以后可在「设置 → 用户」里修改。'
        : '修改用户名会同时迁移你的个人上传区和同步进度；其他设备也需要改成新名字。' }),
      h('label', { class: 'ui-label', text: '用户名' }), input,
      h('div', { class: 'ui-hint', text: '2–24 个字符，可用中英文、数字、_ 和 -，不能以 _ 开头；不能和已有用户重名。' }),
      err,
      h('div', { class: 'ui-dialog-actions' }, skipBtn, okBtn),
    );
    const s = openSheet({ title: firstRun ? '欢迎使用云屿读书' : '设置用户名', body, className: 'ui-dialog-sheet', onClose: () => { if (!done) { done = true; resolve(false); } } });
    setTimeout(() => { try { input.focus(); const len = input.value.length; input.setSelectionRange(len, len); } catch { /* ignore */ } }, 260);
  });
}

function renderUserUi() {
  if (!setUi.userNowEl) return;
  const u = state.user;
  setUi.userNowEl.textContent = u
    ? `当前用户：${u} · 个人上传区 books/${personalDir(u)}/`
    : '还没有设置用户名';
  if (setUi.userBtn) setUi.userBtn.querySelector('span').textContent = u ? '修改用户名' : '设置用户名';
  if (setUi.userListEl) {
    setUi.userListEl.innerHTML = '';
    const users = Object.entries((state.registry && state.registry.users) || {})
      .sort((a, b) => (Number(a[1].createdAt) || 0) - (Number(b[1].createdAt) || 0));
    if (!users.length) return;
    setUi.userListEl.appendChild(h('div', { class: 'rset-label', text: `已注册用户（${users.length}）` }));
    users.forEach(([name, info]) => {
      const joined = Number(info.createdAt) ? new Date(info.createdAt) : null;
      setUi.userListEl.appendChild(h('div', { class: `user-row ${sameUser(name, u) ? 'me' : ''}` },
        h('span', { class: 'user-av', text: name.slice(0, 1).toUpperCase() }),
        h('span', { class: 'user-name', text: name }),
        sameUser(name, u) ? h('span', { class: 'user-tag', text: '我' }) : null,
        h('span', { class: 'user-date', text: joined ? `加入于 ${joined.getFullYear()}-${String(joined.getMonth() + 1).padStart(2, '0')}-${String(joined.getDate()).padStart(2, '0')}` : '' }),
      ));
    });
  }
}

// ---------- 分享消息 ----------
async function refreshMessages() {
  try {
    const res = await loadMessages(getGH(), state.msgFiles || []);
    state.msgs = res.items;
    state.readMsgs = res.read;
  } catch { /* 消息读取失败不影响书架 */ }
  updateMsgBadge();
  if (msgSheetOpen) renderMsgList();
}

function updateMsgBadge() {
  const n = unreadCount(state.user);
  const dot = document.getElementById('msg-dot');
  if (dot) dot.hidden = n === 0;
  if (els.sideMsgs) {
    const b = els.sideMsgs.querySelector('.side-n');
    if (b) { b.hidden = n === 0; b.textContent = String(n); }
  }
  if (els.btnMsgs) { els.btnMsgs.hidden = !state.user; els.btnMsgs.title = n ? `消息（${n} 条未读）` : '消息'; }
  if (els.sideMsgs) els.sideMsgs.hidden = !state.user;
}

let msgListBox = null;
function openMsgsSheet() {
  const body = h('div', { class: 'msg-wrap' });
  msgListBox = body;
  msgSheetOpen = true;
  openSheet({
    title: '消息',
    subtitle: '用户之间分享的图书 · 能读这个仓库的人都能看到 · 每 60 秒自动刷新',
    body,
    className: 'msg-sheet',
    onClose: () => { msgSheetOpen = false; msgListBox = null; },
  });
  renderMsgList();
}

function renderMsgList() {
  const box = msgListBox;
  if (!box) return;
  box.innerHTML = '';
  if (!state.user) {
    box.appendChild(h('div', { class: 'msg-empty' },
      h('div', { class: 'msg-empty-t', text: '还没有设置用户名' }),
      h('div', { class: 'msg-empty-s', text: '设置用户名后才能收到别人分享给你的消息。' }),
      h('button', { class: 'btn primary', type: 'button', text: '去设置用户名', onclick: () => { closeTopSheet(); switchTab('settings'); } }),
    ));
    return;
  }
  const list = visibleMessages(state.user);
  if (!list.length) {
    box.appendChild(h('div', { class: 'msg-empty' },
      h('div', { class: 'msg-empty-ic', html: icon('mail', 30) }),
      h('div', { class: 'msg-empty-t', text: '还没有消息' }),
      h('div', { class: 'msg-empty-s', text: '别人分享图书给你时，会出现在这里，点一下就能直接打开。你也可以在书的「⋯」菜单里选「分享给…」。' }),
    ));
    return;
  }
  list.forEach((m) => {
    const b = m.book || {};
    const row = h('button', { class: `msg-row ${m.read ? '' : 'unread'}`, type: 'button', dataset: { id: m.id }, onclick: () => onMsgClick(m) },
      h('span', { class: 'msg-av', text: String(m.from || '?').slice(0, 1).toUpperCase() }),
      h('span', { class: 'msg-main' },
        h('span', { class: 'msg-line' },
          h('span', { class: 'msg-from', text: m.from || '未知' }),
          h('span', { class: 'msg-act', text: `分享了《${b.title || b.name || '一本书'}》` }),
          m.read ? null : h('span', { class: 'msg-dot' }),
        ),
        m.note ? h('span', { class: 'msg-note', text: m.note }) : null,
        h('span', { class: 'msg-meta', text: `${formatRelTime(Number(m.createdAt) || 0)} · ${b.format ? String(b.format).toUpperCase() + ' · ' : ''}点开直接阅读` }),
      ),
      h('span', { class: 'msg-go', html: icon('chevron-right', 16) }),
    );
    box.appendChild(row);
  });
}

async function onMsgClick(m) {
  markRead(m.id);
  state.readMsgs = new Set(getMsgCache().read);
  updateMsgBadge();
  if (msgSheetOpen) renderMsgList();
  await openSharedBook(m);
}

async function openSharedBook(m) {
  const b = m.book || {};
  const path = b.path || '';
  let book = resolveSharedBook(m, allBooks());
  if (book) {
    if (msgSheetOpen) { msgSheetOpen = false; closeTopSheet(); }
    openFromShelf(book);
    return;
  }
  if (!path) { toast('这条分享没有附带图书'); return; }
  // 可能是别人的个人上传区里的书（不在我的书架上显示）：确认文件还在，再直接打开
  const st = await GH.statFile(getGH(), path).catch(() => null);
  if (!st || !st.sha) {
    infoDialog({ title: '原书已不在书库', message: `《${b.title || basename(path)}》可能已被删除或移走（${path}）。`, confirmText: '知道了' });
    return;
  }
  const name = basename(path);
  const info = detectFormat(name);
  if (!info || !info.supported) {
    infoDialog({ title: '无法打开', message: `《${b.title || name}》的格式暂不支持打开。${info && info.note ? '\n' + info.note : ''}`, confirmText: '知道了' });
    return;
  }
  const underUsers = path.startsWith('_users/');
  const sub = underUsers ? path.split('/').slice(2).join('/') : path;
  book = {
    key: 'gh:' + path, source: 'github', personal: underUsers && !!state.user && path.startsWith(personalDir(state.user) + '/'),
    path, dir: dirname(path), folder: dirname(sub), name,
    title: b.title || bookTitle(name), format: info.format, kind: info.kind, label: info.label,
    supported: info.supported, note: '', size: st.size || 0, sha: st.sha || b.sha || '',
  };
  if (msgSheetOpen) { msgSheetOpen = false; closeTopSheet(); }
  openFromShelf(book);
}

// ---------- 操作记录与撤销 ----------
/** 把提交里的操作说明（含原始路径）转成用户能一眼看懂的标题 */
function prettyOpTitle(firstLine) {
  const line = String(firstLine || '').trim();
  const titleOf = (p) => bookTitle(basename(String(p || '')));
  const folderOf = (p) => {
    const d = dirname(String(p || ''));
    return d ? `「${d.split('/').pop()}」` : '根目录';
  };
  let m;
  if ((m = /^撤销：(.+)$/.exec(line))) return `撤销了：${prettyOpTitle(m[1])}`;
  if ((m = /^上传：(.+)$/.exec(line))) return `上传了《${titleOf(m[1])}》`;
  if ((m = /^删除：(.+)$/.exec(line))) return `删除了《${titleOf(m[1])}》`;
  if ((m = /^发布：(.+?)\s*→\s*(.+)$/.exec(line))) return `发布了《${titleOf(m[2])}》`;
  if ((m = /^重命名：(.+?)\s*→\s*(.+)$/.exec(line))) return `把《${titleOf(m[1])}》改名为《${titleOf(m[2])}》`;
  if ((m = /^移动：(.+?)\s*→\s*(.+)$/.exec(line))) return `把《${titleOf(m[1])}》移到${folderOf(m[2])}`;
  return line;
}

/** 操作记录按自然日分组：今天 / 昨天 / 12月26日 / 2025年12月26日 */
function opDayLabel(iso) {
  if (!iso) return '较早';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '较早';
  const now = new Date();
  const same = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (same(d, now)) return '今天';
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (same(d, y)) return '昨天';
  return `${d.getFullYear() === now.getFullYear() ? '' : d.getFullYear() + '年'}${d.getMonth() + 1}月${d.getDate()}日`;
}

function openHistorySheet() {
  const body = h('div', { class: 'hist-wrap', id: 'hist-list' });
  openSheet({ title: '最近操作', subtitle: '最近 20 条书库改动 · 撤销会生成一次新提交', body, className: 'hist-sheet' });
  renderHistoryList(body);
}

async function renderHistoryList(body) {
  body.innerHTML = '';
  body.appendChild(h('div', { class: 'hist-loading' }, h('div', { class: 'spinner dark' }), h('span', { text: '正在读取操作记录…' })));
  try {
    const cfg = getGH();
    if (!cfg.owner || !cfg.repo) throw new Error('还没有配置 GitHub 仓库');
    const ops = await listOps(cfg, { limit: 20 });
    body.innerHTML = '';
    if (!ops.length) {
      body.appendChild(h('div', { class: 'hist-empty', text: '还没有可撤销的操作。上传、发布、重命名、移动、删除之后，这里会出现对应记录。' }));
      return;
    }
    let lastDay = '';
    ops.forEach((op) => {
      const when = op.date ? formatRelTime(new Date(op.date).getTime()) : '';
      const title = prettyOpTitle(op.firstLine);
      const day = opDayLabel(op.date);
      if (day !== lastDay) {
        lastDay = day;
        body.appendChild(h('div', { class: 'hist-day', text: day }));
      }
      const dirs = Array.from(new Set(op.files.map((f) => dirname(f.filename)).filter(Boolean)));
      const place = dirs.length === 1 ? dirs[0].split('/').pop() : '';
      const meta = [
        op.user || op.author || '未知',
        when,
        place ? `目录 · ${place}` : '',
        op.files.length > 1 ? `${op.files.length} 个文件` : '',
      ].filter(Boolean).join(' · ');
      body.appendChild(h('div', { class: 'hist-row', dataset: { sha: op.sha } },
        h('div', { class: 'hist-main' },
          h('div', { class: 'hist-msg', text: title }),
          h('div', { class: 'hist-meta', text: meta }),
        ),
        h('button', { class: 'btn ghost hist-undo', type: 'button', text: '撤销', onclick: () => doUndo(op, () => renderHistoryList(body)) }),
      ));
    });
  } catch (e) {
    body.innerHTML = '';
    body.appendChild(h('div', { class: 'hist-empty', text: (e && e.message) || '读取操作记录失败' }));
  }
}

async function doUndo(op, rerender) {
  const ok = await confirmDialog({
    title: '撤销这次操作？',
    message: `「${prettyOpTitle(op.firstLine)}」\n\n会生成一个新的提交反向应用这次改动：恢复被删 / 被改的文件、移除新增的文件。如果其中某些文件后来又被改过，会自动跳过并告诉你。`,
    confirmText: '撤销', cancelText: '取消', iconName: 'history',
  });
  if (!ok) return;
  const loading = loadingOverlay('正在撤销…');
  try {
    const res = await undoOp(getGH(), op.sha, state.user || '');
    loading.close();
    if (res.empty) {
      toast('没有可撤销的变更（文件可能已被后续操作改回或删除）', { type: 'info', duration: 4200 });
      if (rerender) rerender();
      return;
    }
    // 被撤销删除（恢复）或删除的路径，清理对应离线缓存
    for (const p of res.paths || []) {
      if (p.sha === null) await cacheDelete('gh:' + p.path.slice(getGH().dir.length + 1)).catch(() => {});
      else {
        const rel = p.path.slice(getGH().dir.length + 1);
        const c = await cacheGet('gh:' + rel).catch(() => null);
        if (c && c.sha && c.sha !== p.sha) await cacheDelete('gh:' + rel).catch(() => {});
      }
    }
    const bits = [`已撤销（${res.applied} 项变更）`];
    if (res.skipped.length) bits.push(`${res.skipped.length} 项因后续被修改未撤销：${res.skipped.slice(0, 2).map((s) => basename(s.path)).join('、')}${res.skipped.length > 2 ? ' 等' : ''}`);
    toast(bits.join('；'), { duration: 4800 });
    await refreshAfterChange({ expectHead: res.commit || '' });
    if (rerender) rerender();
  } catch (e) {
    loading.close();
    toast((e && e.message) || '撤销失败', { type: 'error', duration: 4200 });
  }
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
  renderUserUi();
  updateMsgBadge();
}

function brandSubText() {
  if (state.tab === 'settings') return '书库连接 · 账号同步 · 阅读与存储';
  const total = visibleBooks().length;
  if (!total) return '我的随身书架';
  const gh = state.gh.filter((b) => !b.personal && !state.hidden.has(b.key)).length;
  const mine = state.gh.filter((b) => b.personal && !state.hidden.has(b.key)).length;
  return [`${total} 本书`, gh ? `书库 ${gh}` : '', mine ? `我的上传 ${mine}` : ''].filter(Boolean).join(' · ');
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
  if (n) n.textContent = String(visibleBooks().length);

  // 来源
  els.sideSources.innerHTML = '';
  const srcDefs = [['all', '全部', visibleBooks().length], ['github', 'GitHub 书库', state.gh.filter((b) => !b.personal && !state.hidden.has(b.key)).length], ['mine', '我的上传', state.gh.filter((b) => b.personal && !state.hidden.has(b.key)).length], ['local', '本机书架', state.local.filter((b) => !state.hidden.has(b.key)).length]];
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
  const countOf = (f) => visibleBooks().filter((b) => matchSource(b, state.source) && (b.folder || '') === f).length;
  const totalShown = visibleBooks().filter((b) => matchSource(b, state.source)).length;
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
  if (!state.user) {
    box.appendChild(h('div', { class: 'banner info banner-compact', id: 'user-banner' },
      h('span', { class: 'banner-ic', html: icon('user', 17) }),
      h('div', { class: 'banner-body' }, h('div', { class: 'banner-text', text: '设个名字，就能上传、同步和分享' })),
      h('button', { class: 'link-btn strong', type: 'button', text: '立即设置', onclick: () => openUserDialog({ firstRun: false }) }),
    ));
  }
}

function latestReading() {
  for (const r of recentProgress(40)) {
    const b = findBook(r.key);
    if (b && !state.hidden.has(b.key) && b.supported !== false) return { book: b, prog: r };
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
  const ghCount = state.gh.filter((b) => !b.personal && !state.hidden.has(b.key)).length;
  const mineCount = state.gh.filter((b) => b.personal && !state.hidden.has(b.key)).length;
  const localCount = state.local.filter((b) => !state.hidden.has(b.key)).length;
  if (state.source === 'mine' && mineCount === 0) state.source = 'all';
  sc.appendChild(chip('全部', state.source === 'all', ghCount + mineCount + localCount, () => setSource('all'), 'all'));
  sc.appendChild(chip('GitHub', state.source === 'github', ghCount, () => setSource('github'), 'github'));
  if (mineCount > 0) sc.appendChild(chip('我的上传', state.source === 'mine', mineCount, () => setSource('mine'), 'mine'));
  sc.appendChild(chip('本机', state.source === 'local', localCount, () => setSource('local'), 'local'));
  // 目录：只有一个目录且未筛选时不占一行
  const fc = els.folderChips;
  fc.innerHTML = '';
  const folders = foldersForChips();
  if (state.folder !== 'all' && !folders.includes(state.folder)) state.folder = 'all';
  if (!folders.length || (folders.length === 1 && state.folder === 'all')) { fc.hidden = true; return; }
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
  const total = visibleBooks().length, list = filteredBooks().length;
  let text;
  if (state.managing) text = `已选 ${state.selected.size} 本 · 点封面勾选`;
  else if (state.ghStatus === 'loading' && total === 0) text = '正在同步 GitHub 书库…';
  else text = `共 ${total} 本${list !== total ? ` · 显示 ${list} 本` : ''}`;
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
  const seed = book.title + '|' + book.name;
  const pal = coverPalette(seed);
  const len = (book.title || '').length;
  const sizeCls = len <= 4 ? 's' : len <= 9 ? 'm' : 'l';
  return h('div', { class: `cover ${mini ? 'mini' : ''} size-${sizeCls} cv${coverVariant(seed)}`, style: { background: `linear-gradient(155deg, ${pal.from}, ${pal.to})` }, 'aria-hidden': 'true' },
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
      h('span', { class: `src-dot ${book.source === 'github' ? (book.personal ? 'mine' : 'github') : 'local'}`, text: book.source === 'github' ? (book.personal ? '我' : 'GH') : '本', title: book.source === 'github' ? (book.personal ? '我的上传区' : 'GitHub 书库') : '本机书架' }),
      pending ? h('span', { class: 'badge-pending', text: '待支持' }) : null,
      prog && !pending ? h('span', { class: 'book-prog', title: `已读 ${percentText(prog.percent)}` }, h('i', { style: { width: `${Math.round(clamp(Number(prog.percent) || 0, 0, 1) * 100)}%` } })) : null,
      state.managing
        ? h('span', { class: 'book-check', html: icon('check', 14) })
        : h('button', { class: 'book-more', type: 'button', 'aria-label': `${book.title} 的更多操作`, html: icon('more', 18), onclick: (e) => { e.stopPropagation(); openBookMenu(book); } }),
    ),
    h('div', { class: 'book-title', text: book.title }),
    h('div', { class: 'book-meta', text: `${book.label || ''}${book.size ? ' · ' + formatBytes(book.size) : ''}${book.source === 'github' && state.cachedKeys.has(book.key) ? ' · 离线' : ''}` }),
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
  const total = visibleBooks().length;

  if (!list.length) {
    grid.hidden = true;
    empty.hidden = false;
    if (state.ghStatus === 'loading' && total === 0) {
      empty.appendChild(h('div', { class: 'empty' }, h('div', { class: 'spinner dark' }), h('div', { class: 'empty-t', text: '正在同步 GitHub 书库…' })));
    } else if (total === 0) {
      const hiddenNote = state.hidden.size ? `本机有 ${state.hidden.size} 本书被隐藏，可在「设置 → 记录与数据」恢复显示。` : '';
      empty.appendChild(h('div', { class: 'empty' },
        h('div', { class: 'empty-ic', html: icon('book', 34) }),
        h('div', { class: 'empty-t', text: state.ghStatus === 'error' ? '书架还是空的' : '书架还空着' }),
        h('div', { class: 'empty-s', text: hiddenNote || '可以把本机文件导入到本机书架，或上传到 GitHub 仓库的 books/ 目录；任何放在 books/ 里的书都会自动出现在这里。' }),
        hiddenNote ? null : h('div', { class: 'empty-actions' },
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
  const note = state.selected.size === 0;
  const mineSel = allBooks().filter((b) => state.selected.has(b.key) && b.source === 'github' && b.personal).length;
  const localSel = allBooks().filter((b) => state.selected.has(b.key) && b.source === 'local').length;
  els.mMove.disabled = note;
  els.mDelete.disabled = note;
  els.mMove.classList.toggle('disabled', note);
  els.mDelete.classList.toggle('disabled', note);
  if (els.mPublish) {
    els.mPublish.disabled = mineSel === 0;
    els.mPublish.classList.toggle('disabled', mineSel === 0);
    els.mPublish.title = mineSel ? `把选中的 ${mineSel} 本发布到公用书库` : '先选中「我的上传」里的书';
  }
  if (els.mSync) {
    els.mSync.disabled = localSel === 0;
    els.mSync.classList.toggle('disabled', localSel === 0);
    els.mSync.title = localSel ? `把选中的 ${localSel} 本机书同步到我的上传区（本机那份会合并过去）` : '先选中「本机」书架里的书';
  }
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
  const cached = book.source === 'github' && state.cachedKeys.has(book.key);
  const actions = [
    { label: book.supported === false ? '查看说明' : '打开阅读', icon: 'book', value: 'open' },
  ];
  if (book.source === 'github') {
    actions.push(cached
      ? { label: '清除离线缓存', icon: 'trash', value: 'uncache', hint: '只删本机副本，不影响 GitHub 书库' }
      : { label: '缓存到本机（离线可读）', icon: 'cloud-up', value: 'cache', hint: '下载一份副本到本机，断网也能打开' });
    if (book.personal) {
      actions.push({ label: '发布到公用书库…', icon: 'cloud-up', value: 'publish', hint: '发布后所有使用书库的人都能看到' });
    }
  } else {
    actions.push({ label: '同步到我的上传区', icon: 'cloud-up', value: 'sync', hint: '上传到 GitHub 个人区，多端可见；本机这份自动合并过去' });
  }
  actions.push({ label: '分享给…', icon: 'share', value: 'share', hint: book.source === 'local' ? '先同步到个人上传区，再发分享消息' : '发一条消息，对方点开就能读' });
  actions.push(
    { label: '重命名', icon: 'edit', value: 'rename' },
    { label: '移动到…', icon: 'move', value: 'move' },
  );
  if (book.source === 'github') {
    actions.push({ label: '从本机书架隐藏', icon: 'eye-off', value: 'hide', hint: '只在这台设备不显示，不删 GitHub 内容与离线缓存；可在设置里恢复' });
  }
  actions.push({ label: book.source === 'github' ? '删除（同时删 GitHub）' : '删除本机文件', icon: 'trash', danger: true, value: 'delete' });
  const place = book.source === 'github'
    ? (book.personal ? `我的上传 · ${book.folder ? book.folder + '/' : ''}${book.name}` : `GitHub 书库 · ${book.folder ? book.folder + '/' : '根目录'}${book.name}`)
    : `本机书架 · ${book.folder ? book.folder + '/' : '根目录'}${book.name}`;
  const choice = await actionSheet({
    title: book.title,
    subtitle: `${place}${cached ? ' · 已缓存离线副本' : ''}`,
    actions,
  });
  if (choice === 'open') openFromShelf(book);
  else if (choice === 'cache') cacheBook(book);
  else if (choice === 'uncache') uncacheBook(book);
  else if (choice === 'publish') publishBooks([book]);
  else if (choice === 'sync') syncLocalBooks([book]);
  else if (choice === 'hide') hideBook(book);
  else if (choice === 'share') shareBook(book);
  else if (choice === 'rename') renameBook(book);
  else if (choice === 'move') moveBooks([book]);
  else if (choice === 'delete') deleteBooks([book]);
}

// ---------- 本机隐藏（只影响这台设备的书架显示） ----------
function persistHidden(next) {
  state.hidden = new Set(next || []);
  setHiddenKeys(Array.from(state.hidden));
}
function hideBook(book) {
  if (!book || state.hidden.has(book.key)) return;
  persistHidden([...state.hidden, book.key]);
  state.selected.delete(book.key);
  renderAll();
  updateSettingsLive();
  toast('已从本机书架隐藏；不删 GitHub 内容，可在「设置 → 记录与数据」恢复', { duration: 3600 });
}
function unhideBook(key) {
  if (!state.hidden.has(key)) return;
  const next = new Set(state.hidden);
  next.delete(key);
  persistHidden(next);
  renderAll();
  updateSettingsLive();
  toast('已恢复到书架');
}
function unhideAll() {
  if (!state.hidden.size) return;
  persistHidden([]);
  renderAll();
  updateSettingsLive();
  toast('已恢复全部隐藏的书');
}

async function cacheBook(book) {
  if (book.supported === false) {
    infoDialog({ title: `暂不支持 ${book.label || ''}`, message: `${book.note || '这种格式暂不支持打开。'}\n\n文件名：${book.name}`, confirmText: '知道了' });
    return;
  }
  const loading = loadingOverlay('正在缓存到本机…');
  try {
    const buf = await GH.fetchBookBytes(getGH(), book.path, (name) => loading.update(`正在下载（${name}）…`));
    const bytes = new Uint8Array(buf);
    if (bytes.byteLength > 95 * 1024 * 1024) throw new Error('文件超过 95 MB，无法缓存');
    await cachePut({ key: book.key, path: book.path, name: book.name, sha: book.sha || '', size: bytes.byteLength, blob: new Blob([bytes]) });
    loading.close();
    await refreshCacheKeys();
    toast(`已缓存《${book.title}》，离线也能打开`);
  } catch (e) {
    loading.close();
    toast(`缓存失败：${(e && e.message) || e}`, { type: 'error', duration: 4200 });
  }
}

async function uncacheBook(book) {
  try {
    await cacheDelete(book.key);
    await refreshCacheKeys();
    toast('已清除离线缓存');
  } catch (e) {
    toast(`清除缓存失败：${(e && e.message) || e}`, { type: 'error', duration: 3600 });
  }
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
    validate: (v) => {
      const r = sanitizeName(withSameExt(v, book.name));
      if (!r.ok) return r.error;
      if (book.source === 'github' && /^[_.]/.test(r.name)) return '以 _ 或 . 开头的文件名不会显示在 GitHub 书架';
      return '';
    },
  });
  if (raw == null) return;
  const newName = sanitizeName(withSameExt(raw, book.name)).name;
  if (newName === book.name) return;
  const loading = loadingOverlay('正在重命名…');
  let rnTree = '';
  try {
    if (book.source === 'github') {
      const newRel = joinPath(book.dir || book.folder, newName);
      if (state.gh.some((b) => b.path === newRel && b.key !== book.key)) throw new Error('同目录下已有同名文件');
      const mv = await GH.moveBook(getGH(), book.path, newRel, { message: opMessage(`重命名：${book.path} → ${newRel}`, state.user) });
      migrateKey(book.key, 'gh:' + newRel, { name: newName, title: bookTitle(newName) });
      await cacheMove(book.key, 'gh:' + newRel).catch(() => {});
      rnTree = (mv && mv.commit) || '';
    } else {
      if (state.local.some((b) => b.id !== book.id && b.folder === book.folder && b.name === newName)) throw new Error('同目录下已有同名文件');
      await updateLocal(book.id, { name: newName });
      migrateKey(book.key, book.key, { name: newName, title: bookTitle(newName) });
    }
    loading.close();
    toast('已重命名');
    await refreshAfterChange({ expectHead: rnTree });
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
  const namesAt = (personal, folder) => new Set(state.gh.filter((b) => !!b.personal === !!personal && (b.folder || '') === folder).map((b) => b.name));
  let done = 0; const fails = [];
  let treeSha = '';
  for (const b of moving) {
    loading.update(`正在移动 ${done + fails.length + 1}/${moving.length}：${b.title}`);
    const existing = namesAt(b.personal, target);
    let name = b.name;
    if (existing.has(name)) name = uniqueName(name, existing);
    const newDir = b.personal ? personalDir(state.user, target) : target;
    const newRel = joinPath(newDir, name);
    try {
      const mv = await GH.moveBook(getGH(), b.path, newRel, { message: opMessage(`移动：${b.path} → ${newRel}`, state.user) });
      treeSha = (mv && mv.commit) || treeSha;
      existing.add(name);
      migrateKey(b.key, 'gh:' + newRel, { folder: target, name, title: bookTitle(name) });
      await cacheMove(b.key, 'gh:' + newRel).catch(() => {});
      done++;
    } catch (e) {
      fails.push(`${b.name}：${(e && e.message) || e}`);
      if (e && (e.status === 401 || e.status === 403)) break;
    }
  }
  loading.close();
  if (fails.length) toast(`已移动 ${done} 本，${fails.length} 本失败：${fails[0]}`, { type: 'error', duration: 4200 });
  else toast(`已移动 ${done} 本到「${target || '根目录'}」`);
  await refreshAfterChange({ expectHead: treeSha });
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
  const lines = [];
  if (gh.length) {
    const mine = gh.filter((b) => b.personal).length;
    const pub = gh.length - mine;
    const where = [mine ? `我的上传区 ${mine} 本` : '', pub ? `公用书库 ${pub} 本` : ''].filter(Boolean).join('、');
    lines.push(`· ${gh.length} 本 GitHub 书${where ? `（${where}）` : ''}：会从 GitHub 仓库删除，所有设备同步消失，可在「操作记录」里撤销。`);
  }
  if (loc.length) {
    lines.push(`· ${loc.length} 本本机书：只删除这台设备上的文件，不影响 GitHub 书库，删除后无法恢复。`);
  }
  const ok = await confirmDialog({
    title: books.length === 1 ? `删除《${books[0].title}》？` : `删除 ${books.length} 本书？`,
    message: `${lines.join('\n')}\n对应的阅读进度与书签也会一起清除。\n只想让某本书不在这台设备显示、但保留 GitHub 内容，请在书本「⋯」菜单里选「从本机书架隐藏」。`,
    confirmText: gh.length ? '删除 GitHub 上的书' : '删除本机文件', cancelText: '保留', danger: true, iconName: 'trash',
  });
  if (!ok) return;
  const loading = loadingOverlay('正在删除…');
  let done = 0; const fails = [];
  let treeSha = '';
  for (const b of gh) {
    loading.update(`正在删除 ${done + fails.length + 1}/${books.length}：${b.title}`);
    try {
      const del = await GH.deleteBook(getGH(), b.path, { message: opMessage(`删除：${b.path}`, state.user) });
      treeSha = (del && del.commit) || treeSha;
      removeProgress(b.key); removeAllMarks(b.key); done++;
      await cacheDelete(b.key).catch(() => {});
      if (state.hidden.delete(b.key)) persistHidden(state.hidden);
    } catch (e) {
      if (e && e.status === 404) { removeProgress(b.key); removeAllMarks(b.key); done++; await cacheDelete(b.key).catch(() => {}); }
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
  await refreshAfterChange({ expectHead: treeSha });
}

// ---------- 添加 / 导入 / 上传 ----------
async function showAddSheet() {
  const cfg = getGH();
  const actions = [
    { label: '导入本机文件', icon: 'import', value: 'local', hint: '可选多个文件，存入本机书架' },
  ];
  // 文件夹导入依赖 webkitdirectory，Android WebView 不支持，原生壳里不提供
  if (!IS_NATIVE) actions.push({ label: '导入本机文件夹', icon: 'folder-down', value: 'folder', hint: '保留文件夹里的子目录结构' });
  actions.push({
    label: '上传到 GitHub 书库', icon: 'cloud-up', value: 'upload',
    hint: cfg.token ? '存入我的上传区，也可选公用书库' : '需要先在「设置」填写 GitHub Token',
  });
  const choice = await actionSheet({ title: '添加书籍', subtitle: '本机文件保存在这台设备；上传会提交到 GitHub 书库', actions });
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
    // 可选：导入后自动同步到我的上传区（默认关闭；需已设置用户名与 Token）
    if (res.added.length && getPrefs().autoSyncLocal) {
      const cfg = getGH();
      if (cfg.token && state.user) await syncLocalBooks(res.added.map(toBookFromLocal), { auto: true });
      else toast('已导入，但未自动同步：请先在「设置」填好用户名与 GitHub Token', { duration: 4200 });
    }
  } catch (e) {
    loading.close();
    toast(`导入失败：${(e && e.message) || e}`, { type: 'error', duration: 4200 });
  }
}

// ---------- 本机书同步到「我的上传区」（上传后合并本机记录，不留两份） ----------
async function ensureSyncReady({ auto = false } = {}) {
  const cfg = getGH();
  if (!cfg.owner || !cfg.repo) {
    if (!auto) { toast('请先在「设置」填写 GitHub 仓库'); switchTab('settings'); }
    return null;
  }
  if (!cfg.token) {
    if (auto) { toast('自动同步未执行：还没有 GitHub Token', { duration: 3600 }); return null; }
    const go = await confirmDialog({
      title: '需要 GitHub Token',
      message: '同步到 GitHub 个人上传区需要先在「设置」里填写 Token（只授权本仓库，权限选 Contents: Read and write）。现在去设置吗？',
      confirmText: '去设置', cancelText: '取消',
    });
    if (go) switchTab('settings');
    return null;
  }
  if (!state.user) {
    if (auto) { toast('自动同步未执行：请先设置用户名', { duration: 3600 }); return null; }
    const ok = await openUserDialog({ firstRun: false });
    if (!ok || !state.user) return null;
  }
  return cfg;
}

/** 上传成功后把本机书合并成 GitHub 书：进度/书签迁到 gh: 键、写入离线缓存、删掉本机记录 */
async function absorbLocalToGh(localBook, rel, { bytes, sha } = {}) {
  const name = basename(rel);
  const folder = localBook.folder || '';
  migrateKey(localBook.key, 'gh:' + rel, { folder, name, title: bookTitle(name) });
  if (bytes && bytes.byteLength) {
    try {
      await cachePut({
        key: 'gh:' + rel, path: rel, name,
        sha: sha || localBook.sha || '', size: bytes.byteLength, blob: new Blob([bytes]),
      });
    } catch { /* 离线缓存失败不影响同步 */ }
  }
  let merged = true;
  try { await deleteLocalMany([localBook.id]); } catch { merged = false; }
  state.selected.delete(localBook.key);
  return { merged };
}

/**
 * 把本机书同步到我的上传区（books/_users/<用户名>/<原目录>/<文件名>）。
 * 上传成功后本机那份合并为 GitHub 书（不留两份，多端可见，离线缓存照常可读）。
 * auto=true 时不弹冲突窗：同内容跳过/合并，同名不同内容自动改名。
 */
async function syncLocalBooks(books, { auto = false } = {}) {
  const locals = (books || []).filter((b) => b && b.source === 'local');
  if (!locals.length) return;
  const cfg = await ensureSyncReady({ auto });
  if (!cfg) return;
  const prep = loadingOverlay(auto ? '正在自动同步到我的上传区…' : '正在读取本机文件…');
  const items = [];
  const skipped = [];
  try {
    for (let i = 0; i < locals.length; i++) {
      const b = locals[i];
      prep.update(`正在读取 ${i + 1}/${locals.length}：${b.name}`);
      const info = detectFormat(b.name);
      if (!info) { skipped.push(`${b.name}（不支持的格式）`); continue; }
      if (!info.supported) { skipped.push(`${b.name}（${info.note || '暂不支持的格式'}）`); continue; }
      if ((b.size || 0) > 95 * 1024 * 1024) { skipped.push(`${b.name}（超过 95 MB 限制）`); continue; }
      const safe = sanitizeName(b.name);
      if (!safe.ok) { skipped.push(`${b.name}（${safe.error}）`); continue; }
      if (/^[_.]/.test(safe.name)) { skipped.push(`${b.name}（以 _ 或 . 开头的文件名不会显示在书架）`); continue; }
      try {
        const bytes = await getLocalBytes(b.id);
        if (!bytes || !bytes.byteLength) { skipped.push(`${b.name}（文件为空）`); continue; }
        const sha = await gitBlobSha(bytes);
        items.push({ name: safe.name, folder: b.folder || '', sha, bytes, book: b });
      } catch (e) { skipped.push(`${b.name}（${(e && e.message) || '读取失败'}）`); }
    }
  } finally {
    prep.close();
  }
  if (!items.length) {
    toast(`没有可同步的文件${skipped.length ? '：' + skipped[0] : ''}`, { type: 'error', duration: 4200 });
    return;
  }
  const existing = state.gh.filter((b) => b.personal).map((b) => ({ name: b.name, folder: b.folder || '', sha: b.sha || '', path: b.path }));
  const folders = Array.from(new Set(items.map((it) => it.folder)));
  let plan = [];
  for (const folder of folders) {
    plan = plan.concat(classifyDest(items.filter((it) => it.folder === folder), existing, folder, 'personal'));
  }
  // 目标位置已有同名且内容相同的文件：不用再传，直接把本机记录合并过去
  const exists = plan.filter((p) => p.status === 'exists');
  const rest = plan.filter((p) => p.status !== 'exists');
  let merged = 0; const mergeFails = [];
  for (const it of exists) {
    const rel = joinPath(personalDir(state.user, it.folder), it.name);
    const res = await absorbLocalToGh(it.book, rel, { bytes: it.bytes, sha: it.sha });
    merged++;
    if (!res.merged) mergeFails.push(`${it.name}：已合并但本机记录未移除`);
  }
  if (!rest.length) {
    const bits = [];
    if (merged) bits.push(`已合并 ${merged} 本到我的上传区（已有相同文件）`);
    if (skipped.length) bits.push(`跳过 ${skipped.length} 个`);
    if (mergeFails.length) bits.push(mergeFails[0]);
    toast(bits.join('；') || '没有可同步的文件', { type: mergeFails.length ? 'error' : 'info', duration: 4600 });
    await refreshAfterChange();
    if (!state.local.length && state.source === 'local') { state.source = 'all'; renderAll(); }
    return;
  }
  const namesByFolder = new Map(folders.map((f) => [f, new Set(existing.filter((b) => (b.folder || '') === f).map((b) => b.name))]));
  const dirOf = (it) => personalDir(state.user, it.folder);
  const existingOf = (it) => namesByFolder.get(it.folder) || new Set();
  let picks;
  if (auto) {
    picks = [];
    const used = new Map(folders.map((f) => [f, new Set(namesByFolder.get(f) || [])]));
    for (const it of rest) {
      const set = used.get(it.folder) || new Set();
      let name = it.name;
      if (set.has(name)) name = uniqueName(name, set);
      set.add(name);
      used.set(it.folder, set);
      picks.push({ item: it, name });
    }
  } else {
    picks = await uploadConfirmDialog(rest, { mode: 'sync', skipped, dirOf, existingOf });
    if (!picks) {
      // 用户取消：不传新文件，但已确认「同内容合并」的本机记录仍保留合并结果
      if (merged) { toast(`已合并 ${merged} 本已存在的相同文件`); await refreshAfterChange(); }
      return;
    }
  }
  let done = 0; const fails = [];
  let treeSha = '';
  if (picks && picks.length) {
    const loading = loadingOverlay(`正在同步 0/${picks.length}…`);
    for (let i = 0; i < picks.length; i++) {
      const p = picks[i];
      const it = p.item;
      const b = it.book;
      const rel = joinPath(personalDir(state.user, it.folder), p.name);
      loading.update(`正在同步 ${i + 1}/${picks.length}：${p.name}`);
      try {
        const up = await GH.uploadBook(cfg, rel, it.bytes, { message: opMessage(`同步：${rel}`, state.user) });
        treeSha = (up && up.commit) || treeSha;
        const res = await absorbLocalToGh(b, rel, { bytes: it.bytes, sha: it.sha });
        if (!res.merged) fails.push(`${it.name}：已上传，但本机记录未移除`);
        done++;
      } catch (e) {
        fails.push(`${it.name}：${(e && e.message) || e}`);
        if (e && (e.status === 401 || e.status === 403)) break;
      }
    }
    loading.close();
  }
  const dest = `books/${personalDir(state.user)}`;
  const bits = [];
  if (done || merged) bits.push(`已同步 ${done + merged} 本到 ${dest}（本机已合并，多端可见）`);
  if (skipped.length) bits.push(`跳过 ${skipped.length} 个`);
  if (fails.length) bits.push(`${fails.length} 个未完成：${fails[0]}`);
  const allFails = mergeFails.concat(fails);
  if (!bits.length) bits.push('没有可同步的文件');
  toast(bits.join('；'), { type: allFails.length ? 'error' : 'info', duration: 4800 });
  await refreshAfterChange({ expectHead: treeSha });
  if (!state.local.length && state.source === 'local') { state.source = 'all'; renderAll(); }
}

async function pickUploadFiles() {
  const cfg = getGH();
  if (!cfg.owner || !cfg.repo) { toast('请先在「设置」填写 GitHub 仓库'); switchTab('settings'); return; }
  if (!cfg.token) {
    const go = await confirmDialog({
      title: '需要 GitHub Token',
      message: '上传到 GitHub 书库需要先在「设置」里填写 Token（只授权本仓库，权限选 Contents: Read and write）。现在去设置吗？',
      confirmText: '去设置', cancelText: '取消',
    });
    if (go) switchTab('settings');
    return;
  }
  if (!state.user) {
    const ok = await openUserDialog({ firstRun: false });
    if (!ok || !state.user) return;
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
  if (!state.user) {
    const ok = await openUserDialog({ firstRun: false });
    if (!ok || !state.user) return;
  }
  const scope = await actionSheet({
    title: '上传到哪里？',
    subtitle: `将上传 ${files.length} 个文件到 ${cfg.owner}/${cfg.repo} 的 ${cfg.dir}/ 目录`,
    actions: [
      { label: '我的上传区（推荐）', icon: 'user', value: 'personal', hint: `books/${personalDir(state.user)}/ · 只有你自己在书架看到，之后可随时发布到公用书库` },
      { label: '公用书库', icon: 'cloud-up', value: 'public', hint: 'books/ 下的公用目录 · 所有使用这个书库的人都能看到' },
    ],
  });
  if (!scope) return;
  const personal = scope === 'personal';
  const folders = state.gh.filter((b) => !!b.personal === personal).map((b) => b.folder).filter(Boolean);
  const cur = state.folder !== 'all' && folders.includes(state.folder) ? state.folder : '';
  const target = await chooseFolderDialog({
    title: personal ? '上传到我的上传区' : '上传到公用书库',
    message: `将把 ${files.length} 个文件提交到 books/${personal ? personalDir(state.user) + '/' : ''} 下的目录。选择已有目录或在下方输入新目录：`,
    folders, current: cur, confirmText: '下一步：检查冲突',
  });
  if (target == null) return;
  await doUpload(files, target, scope);
}

async function doUpload(files, target, scope = 'personal') {
  const cfg = getGH();
  if (!state.user) {
    const ok = await openUserDialog({ firstRun: false });
    if (!ok || !state.user) return;
  }
  const personal = scope === 'personal';
  const existing = (personal ? state.gh.filter((b) => b.personal) : state.gh.filter((b) => !b.personal))
    .map((b) => ({ name: b.name, folder: b.folder || '', sha: b.sha || '', path: b.path }));
  const skipped = [];
  const items = [];
  for (const f of files) {
    const info = detectFormat(f.name);
    if (!info) { skipped.push(`${f.name}（不支持的格式）`); continue; }
    if (!info.supported) { skipped.push(`${f.name}（${info.note || '暂不支持的格式'}）`); continue; }
    if (!f.size) { skipped.push(`${f.name}（文件为空）`); continue; }
    if (f.size > 95 * 1024 * 1024) { skipped.push(`${f.name}（超过 95 MB 限制）`); continue; }
    const safe = sanitizeName(f.name);
    if (!safe.ok) { skipped.push(`${f.name}（${safe.error}）`); continue; }
    if (/^[_.]/.test(safe.name)) { skipped.push(`${f.name}（以 _ 或 . 开头的文件名不会显示在书架）`); continue; }
    items.push({ file: f, name: safe.name, size: f.size, sha: '', bytes: null });
  }
  if (!items.length) {
    toast(`没有可上传的文件${skipped.length ? '：' + skipped[0] : ''}`, { type: 'error', duration: 4200 });
    return;
  }
  const prep = loadingOverlay(`正在检查文件 0/${items.length}…`);
  const valid = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    prep.update(`正在检查文件 ${i + 1}/${items.length}：${it.name}`);
    try {
      it.bytes = new Uint8Array(await it.file.arrayBuffer());
      it.sha = await gitBlobSha(it.bytes);
      valid.push(it);
    } catch (e) {
      skipped.push(`${it.name}（读取失败）`);
    }
  }
  prep.close();
  const plan = classifyDest(valid, existing, target, scope);
  const existingNames = new Set(existing.filter((b) => (b.folder || '') === target).map((b) => b.name));
  const needsDialog = skipped.length > 0 || plan.some((p) => p.status !== 'new');
  let picks;
  if (needsDialog) {
    picks = await uploadConfirmDialog(plan, { target, personal, mode: 'upload', skipped, existingNames });
  } else {
    picks = plan.map((p) => ({ item: p, name: p.name }));
  }
  if (!picks) return;
  if (!picks.length) { toast('没有要上传的文件'); return; }
  const loading = loadingOverlay(`正在上传 0/${picks.length}…`);
  let done = 0; const fails = [];
  let treeSha = '';
  for (let i = 0; i < picks.length; i++) {
    const p = picks[i];
    const it = p.item;
    const baseDir = personal ? personalDir(state.user, target) : target;
    const rel = joinPath(baseDir, p.name);
    loading.update(`正在上传 ${i + 1}/${picks.length}：${p.name}`);
    try {
      const up = await GH.uploadBook(cfg, rel, it.bytes, { message: opMessage(`上传：${rel}`, state.user) });
      treeSha = (up && up.commit) || treeSha;
      done++;
    } catch (err) {
      fails.push(`${it.name}：${(err && err.message) || err}`);
      if (err && (err.status === 401 || err.status === 403)) break;
    }
  }
  loading.close();
  const destText = `books/${personal ? personalDir(state.user, target) : target}${target ? '/' : ''}`;
  const bits = [];
  if (done) bits.push(`已上传 ${done} 本到 ${destText}`);
  if (skipped.length) bits.push(`跳过 ${skipped.length} 个`);
  if (fails.length) bits.push(`失败 ${fails.length} 个：${fails[0]}`);
  if (!bits.length) bits.push('没有可上传的文件');
  toast(bits.join('；'), { type: fails.length ? 'error' : 'info', duration: 4800 });
  if (done) {
    if (state.source === 'local') state.source = 'all';
    if (personal && state.source === 'github') state.source = 'mine';
    if (state.folder !== 'all' && state.folder !== target) state.folder = target || 'all';
  }
  await refreshAfterChange({ expectHead: treeSha });
}

/**
 * 上传 / 发布前的冲突确认弹窗。
 * plan: classifyDest 的结果；opts: { target, personal, mode: 'upload'|'publish', skipped, existingNames }
 * 返回 Promise<Array<{item, name}> | null>；null 表示取消
 */
function uploadConfirmDialog(plan, { target = '', personal = true, mode = 'upload', skipped = [], existingNames = new Set(), dirOf = null, existingOf = null } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (val) => { if (done) return; done = true; resolve(val); s.close(); };
    const baseDir = personal ? personalDir(state.user, target) : target;
    const verb = mode === 'publish' ? '发布' : mode === 'sync' ? '同步' : '上传';
    const perItemDir = typeof dirOf === 'function';
    const rowDir = (it) => (perItemDir ? dirOf(it) : baseDir);
    const namesOf = (it) => (typeof existingOf === 'function' ? existingOf(it) : existingNames);
    const rows = [];
    const body = h('div', { class: 'ui-dialog up-dialog' });
    if (perItemDir) body.appendChild(h('div', { class: 'up-dest', text: `目标位置：books/${personalDir(state.user)}/（保留每本书的本机目录）` }));
    else body.appendChild(h('div', { class: 'up-dest', text: `目标位置：books/${baseDir}${target ? '/' : ''}` }));
    if (skipped.length) {
      body.appendChild(h('div', { class: 'up-skipped', text: `已忽略 ${skipped.length} 个文件：${skipped.slice(0, 3).join('、')}${skipped.length > 3 ? ' 等' : ''}` }));
    }
    const bigCount = plan.filter((it) => {
      const size = Number(it.size || (it.book && it.book.size) || (it.bytes && it.bytes.byteLength) || 0);
      return size > 50 * 1024 * 1024;
    }).length;
    if (bigCount) {
      body.appendChild(h('div', { class: 'up-skipped', text: `有 ${bigCount} 个文件超过 50 MB：GitHub 会警告大文件、仓库会明显变大，手机上传也较慢（超过 95 MB 无法上传）。` }));
    }
    const listEl = h('div', { class: 'up-list' });
    body.appendChild(listEl);
    const errEl = h('div', { class: 'ui-field-err' });
    const okBtn = h('button', { class: 'btn primary', type: 'button', id: 'up-confirm' });
    const cancelBtn = h('button', { class: 'btn ghost', type: 'button', text: '取消', onclick: () => finish(null) });
    body.appendChild(h('div', { class: 'ui-dialog-actions' }, cancelBtn, okBtn));

    const usedByDir = new Map();
    const usedFor = (it) => {
      const dir = rowDir(it);
      if (!usedByDir.has(dir)) usedByDir.set(dir, new Set(namesOf(it)));
      return usedByDir.get(dir);
    };
    plan.forEach((it) => {
      const row = { it, include: it.status === 'new' || it.status === 'rename', name: it.name, input: null, subEl: null, destEl: null, dir: rowDir(it), nameSet: namesOf(it), err: h('div', { class: 'ui-field-err up-row-err' }) };
      if (it.status === 'rename' || (it.status === 'dup' && it.conflictName)) {
        const used = usedFor(it);
        row.name = uniqueName(it.name, used);
        used.add(row.name);
      }
      if (it.status === 'dup') row.include = false;
      rows.push(row);
    });

    rows.forEach((row, idx) => {
      const it = row.it;
      const item = h('div', { class: `up-row ${it.status}`, dataset: { idx: String(idx), status: it.status } });
      if (it.status === 'exists') {
        item.appendChild(h('div', { class: 'up-row-main' },
          h('div', { class: 'up-row-name', text: it.name }),
          h('div', { class: 'up-row-sub', text: personal ? '上传区目标目录里已有同名且内容相同的文件，将跳过' : '公用书库里已有这个文件，将跳过' })));
      } else if (it.status === 'dup') {
        const where = it.same ? `${it.same.folder ? it.same.folder + '/' : ''}${it.same.name}` : '公用书库';
        const chk = h('input', { type: 'checkbox', class: 'up-dup-chk' });
        chk.addEventListener('change', () => { row.include = chk.checked; if (row.input) row.input.disabled = !chk.checked; sync(); });
        item.appendChild(h('div', { class: 'up-row-main' },
          h('div', { class: 'up-row-name', text: it.name }),
          h('div', { class: 'up-row-sub', text: `公用书库已有相同内容（${where}），默认跳过` })));
        item.appendChild(h('label', { class: 'up-dup-line' }, chk, h('span', { text: '仍要副本' })));
        if (it.conflictName) {
          const inp = h('input', { class: 'ui-input up-name', type: 'text', value: row.name, maxlength: '160', autocomplete: 'off', spellcheck: 'false', disabled: true });
          row.input = inp;
          inp.addEventListener('input', () => { row.name = inp.value; sync(); });
          item.appendChild(h('div', { class: 'up-rename' }, h('span', { class: 'up-rename-label', text: '目标目录已有同名但内容不同的文件，副本请改名为：' }), inp));
        }
        row.destEl = h('div', { class: 'up-row-dest' });
        item.appendChild(row.destEl);
        item.appendChild(row.err);
      } else {
        item.appendChild(h('div', { class: 'up-row-name', text: it.name }));
        if (it.status === 'rename') {
          const inp = h('input', { class: 'ui-input up-name', type: 'text', value: row.name, maxlength: '160', autocomplete: 'off', spellcheck: 'false' });
          row.input = inp;
          inp.addEventListener('input', () => { row.name = inp.value; sync(); });
          item.appendChild(h('div', { class: 'up-rename' }, h('span', { class: 'up-rename-label', text: personal ? '上传区目标目录已有同名但内容不同的文件，请改个名字：' : '公用书库目标目录已有同名但内容不同的文件，请改个名字：' }), inp));
        }
        row.destEl = h('div', { class: 'up-row-dest' });
        item.appendChild(row.destEl);
        item.appendChild(row.err);
      }
      row.item = item;
      listEl.appendChild(item);
    });

    const sync = () => {
      let count = 0; let bad = false;
      const chosen = new Set();
      rows.forEach((row) => {
        const it = row.it;
        row.err.textContent = '';
        row.item.classList.remove('on', 'bad');
        if (it.status === 'exists') return;
        if (!row.include) {
          if (row.destEl) row.destEl.textContent = '';
          return;
        }
        let finalName = it.name;
        if (row.input) {
          const r = sanitizeName(withSameExt(row.input.value.trim(), it.name));
          if (!r.ok) { row.err.textContent = r.error; bad = true; row.item.classList.add('bad'); return; }
          if (/^[_.]/.test(r.name)) { row.err.textContent = '文件名不能以 _ 或 . 开头（这类文件不会显示在书架）'; bad = true; row.item.classList.add('bad'); return; }
          if (row.nameSet.has(r.name)) { row.err.textContent = '目标目录已有同名文件，请换一个名字'; bad = true; row.item.classList.add('bad'); return; }
          finalName = r.name;
          row.name = finalName;
        }
        const nameKey = `${row.dir}\u0000${finalName}`;
        if (chosen.has(nameKey)) {
          row.err.textContent = '文件名与其他待处理文件重复，请换一个名字';
          bad = true; row.item.classList.add('bad');
          return;
        }
        chosen.add(nameKey);
        row.name = finalName;
        row.item.classList.add('on');
        if (row.destEl) row.destEl.textContent = `将${verb}为 books/${joinPath(row.dir, finalName)}`;
        count++;
      });
      okBtn.textContent = mode === 'publish' ? `发布 ${count} 本` : mode === 'sync' ? `确认同步 ${count} 本` : `确认上传 ${count} 个`;
      okBtn.disabled = bad || count === 0;
      if (bad) return null;
      return rows.filter((r) => r.item.classList.contains('on')).map((r) => ({ item: r.it, name: r.name }));
    };
    okBtn.addEventListener('click', () => {
      const picks = sync();
      if (picks && picks.length) finish(picks);
    });
    sync();
    const sheetTitle = mode === 'publish' ? '发布到公用书库' : mode === 'sync' ? '同步到我的上传区' : (personal ? '上传到我的上传区' : '上传到公用书库');
    const s = openSheet({
      title: sheetTitle,
      subtitle: mode === 'sync' ? '本机那份会合并到 GitHub 个人上传区；同名同内容跳过，同名不同内容请改名' : '确认要上传的文件：同内容默认跳过，同名不同内容请改名',
      body,
      className: 'ui-dialog-sheet up-sheet',
      onClose: () => { if (!done) { done = true; resolve(null); } },
    });
  });
}

// ---------- 发布到公用书库 ----------
async function publishBooks(books) {
  const list = (books || []).filter((b) => b.source === 'github' && b.personal);
  if (!list.length) { toast('只有「我的上传」里的书可以发布到公用书库', { type: 'info' }); return; }
  const cfg = getGH();
  if (!cfg.token) {
    const go = await confirmDialog({ title: '需要 GitHub Token', message: '发布图书需要先在「设置」里填写 Token。现在去设置吗？', confirmText: '去设置', cancelText: '取消' });
    if (go) switchTab('settings');
    return;
  }
  if (!state.user) {
    const ok = await openUserDialog({ firstRun: false });
    if (!ok || !state.user) return;
  }
  const folders = state.gh.filter((b) => !b.personal).map((b) => b.folder).filter(Boolean);
  const target = await chooseFolderDialog({
    title: '发布到公用书库',
    message: `把选中的 ${list.length} 本书移动到公用书库目录（所有使用这个书库的人都能看到）。选择目录或在下方新建目录：`,
    folders, current: '', confirmText: '下一步：检查冲突',
  });
  if (target == null) return;
  const existing = state.gh.filter((b) => !b.personal).map((b) => ({ name: b.name, folder: b.folder || '', sha: b.sha || '', path: b.path }));
  const plan = classifyDest(list.map((b) => ({ name: b.name, sha: b.sha || '', book: b })), existing, target, 'public');
  const existingNames = new Set(existing.filter((b) => (b.folder || '') === target).map((b) => b.name));
  const picks = await uploadConfirmDialog(plan, { target, personal: false, mode: 'publish', skipped: [], existingNames });
  if (!picks) return;
  if (!picks.length) { toast('没有要发布的文件'); return; }
  const loading = loadingOverlay(`正在发布 0/${picks.length}…`);
  let done = 0; const fails = [];
  let treeSha = '';
  for (let i = 0; i < picks.length; i++) {
    const p = picks[i];
    const b = p.item.book;
    const newRel = joinPath(target, p.name);
    loading.update(`正在发布 ${i + 1}/${picks.length}：${p.name}`);
    try {
      const mv = await GH.moveBook(cfg, b.path, newRel, { message: opMessage(`发布：${b.path} → ${newRel}`, state.user) });
      treeSha = (mv && mv.commit) || treeSha;
      migrateKey(b.key, 'gh:' + newRel, { folder: target, name: p.name, title: bookTitle(p.name) });
      await cacheMove(b.key, 'gh:' + newRel).catch(() => {});
      state.selected.delete(b.key);
      done++;
    } catch (e) {
      fails.push(`${b.name}：${(e && e.message) || e}`);
      if (e && (e.status === 401 || e.status === 403)) break;
    }
  }
  loading.close();
  if (fails.length) toast(`已发布 ${done} 本，${fails.length} 本失败：${fails[0]}`, { type: 'error', duration: 4600 });
  else toast(`已发布 ${done} 本到公用书库「${target || '根目录'}」`);
  await refreshAfterChange({ expectHead: treeSha });
}

// ---------- 分享图书（写一条消息到 .reader/_msg/） ----------
function shareTargetDialog(book, others) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (val) => { if (done) return; done = true; resolve(val); s.close(); };
    const boxes = [];
    const allChk = h('input', { type: 'checkbox', id: 'sh-all' });
    const userList = h('div', { class: 'sh-users' });
    if (!others.length) {
      userList.appendChild(h('div', { class: 'sh-hint', text: '仓库注册表里还没有其他用户；可以先选「所有人」，或者让对方先设置一次用户名。' }));
    } else {
      others.forEach((n) => {
        const cb = h('input', { type: 'checkbox', class: 'sh-user', value: n });
        const row = h('label', { class: 'sh-user-row' }, cb, h('span', { class: 'sh-user-av', text: n.slice(0, 1).toUpperCase() }), h('span', { class: 'sh-user-name', text: n }));
        boxes.push([n, cb]);
        userList.appendChild(row);
      });
    }
    const allRow = h('label', { class: 'sh-user-row sh-all-row' }, allChk, h('span', { class: 'sh-user-av', text: '全' }), h('span', { class: 'sh-user-name', text: '所有人（能读仓库的人都算收到）' }));
    const noteIn = h('textarea', { class: 'ui-input sh-note', id: 'sh-note', rows: '2', maxlength: '200', placeholder: '附一句话（可选，最多 200 字）' });
    const countEl = h('span', { class: 'sh-count', text: '0/200' });
    const errEl = h('div', { class: 'ui-field-err', id: 'sh-err' });
    allChk.addEventListener('change', () => {
      boxes.forEach(([, cb]) => { if (allChk.checked) cb.checked = false; cb.disabled = allChk.checked; });
      errEl.textContent = '';
    });
    boxes.forEach(([, cb]) => cb.addEventListener('change', () => { if (cb.checked) allChk.checked = false; errEl.textContent = ''; }));
    noteIn.addEventListener('input', () => { countEl.textContent = `${noteIn.value.length}/200`; });
    const sendBtn = h('button', { class: 'btn primary', type: 'button', id: 'sh-send', html: icon('send', 16) + '<span>发送分享</span>' });
    sendBtn.addEventListener('click', () => {
      let to;
      if (allChk.checked) to = '*';
      else {
        const names = boxes.filter(([, cb]) => cb.checked).map(([n]) => n);
        if (!names.length) { errEl.textContent = '请选择收件人，或勾选「所有人」'; return; }
        to = names;
      }
      finish({ to, note: noteIn.value.trim().slice(0, 200) });
    });
    const place = book.source === 'local'
      ? book.name
      : (book.personal ? `我的上传 · ${book.folder ? book.folder + '/' : ''}${book.name}` : `GitHub 书库 · ${book.folder ? book.folder + '/' : ''}${book.name}`);
    const body = h('div', { class: 'ui-dialog share-dialog' },
      h('div', { class: 'sh-book' },
        h('div', { class: 'sh-book-t', text: `《${book.title}》` }),
        h('div', { class: 'sh-book-p', text: place }),
      ),
      h('div', { class: 'ui-label', text: '发给谁' }),
      allRow, userList,
      h('div', { class: 'ui-label', text: '附言' }), noteIn,
      h('div', { class: 'sh-count-row' }, countEl),
      h('div', { class: 'sh-vis' }, h('span', { class: 'sh-vis-ic', html: icon('info', 15) }), h('span', { text: '能读这个书库的人都能看到这条消息和这本书，60 天后自动不再显示。' })),
      errEl,
      h('div', { class: 'ui-dialog-actions' },
        h('button', { class: 'btn ghost', type: 'button', text: '取消', onclick: () => finish(null) }),
        sendBtn,
      ),
    );
    const s = openSheet({ title: '分享图书', subtitle: `以「${state.user}」的身份发送一条分享消息`, body, className: 'ui-dialog-sheet share-sheet', onClose: () => { if (!done) { done = true; resolve(null); } } });
  });
}

async function shareBook(book) {
  const cfg = getGH();
  if (!cfg.owner || !cfg.repo) { toast('请先在「设置」填写 GitHub 仓库'); switchTab('settings'); return; }
  if (!cfg.token) {
    const go = await confirmDialog({ title: '需要 GitHub Token', message: '分享图书会把一条分享消息写进书库，需要先在「设置」里填写 Token。', confirmText: '去设置', cancelText: '取消' });
    if (go) switchTab('settings');
    return;
  }
  if (!state.user) {
    const ok = await openUserDialog({ firstRun: false });
    if (!ok || !state.user) return;
  }
  let target = book;
  if (book.source === 'local') {
    const go = await confirmDialog({
      title: '先同步再分享',
      message: `《${book.title}》现在只在本机。分享前会先同步到你的个人上传区（本机这份会合并过去，多端可见），再发消息给对方。`,
      confirmText: '同步并分享', cancelText: '取消',
    });
    if (!go) return;
    const loading = loadingOverlay('正在同步到我的上传区…');
    try {
      const bytes = await getLocalBytes(book.id);
      if (!bytes || !bytes.byteLength) throw new Error('文件内容为空');
      const folder = book.folder || '';
      const pdir = personalDir(state.user, folder);
      let rel = joinPath(pdir, book.name);
      const sha = await gitBlobSha(bytes);
      let exist = state.gh.find((x) => x.source === 'github' && x.path === rel);
      if (exist && exist.sha && exist.sha !== sha) {
        const used = new Set(state.gh.filter((x) => x.personal && (x.folder || '') === folder).map((x) => x.name));
        rel = joinPath(pdir, uniqueName(book.name, used));
        exist = null;
      }
      let upTree = '';
      if (!exist) {
        const up = await GH.uploadBook(cfg, rel, bytes, { message: opMessage(`同步：${rel}`, state.user) });
        upTree = (up && up.commit) || '';
      }
      const absorbed = await absorbLocalToGh(book, rel, { bytes, sha });
      loading.close();
      await refreshAfterChange({ expectHead: upTree });
      if (!absorbed.merged) toast('已同步，但本机旧记录未移除，可在本机书架手动删除', { type: 'info', duration: 3600 });
      target = state.gh.find((x) => x.path === rel);
      if (!target) {
        const name = basename(rel);
        const info = detectFormat(name) || {};
        target = { key: 'gh:' + rel, source: 'github', personal: true, path: rel, dir: dirname(rel), folder, name, title: bookTitle(name), format: info.format || book.format, label: info.label || book.label, sha };
      }
    } catch (e) {
      loading.close();
      toast(`同步失败，未发送分享：${(e && e.message) || e}`, { type: 'error', duration: 4200 });
      return;
    }
  }
  await refreshRegistry().catch(() => {});
  const others = Object.keys((state.registry && state.registry.users) || {}).filter((n) => !sameUser(n, state.user));
  const res = await shareTargetDialog(target, others);
  if (!res) return;
  const loading = loadingOverlay('正在发送分享…');
  try {
    const msg = await sendShare({
      book: { path: target.path, sha: target.sha, title: target.title, name: target.name, format: target.format, label: target.label },
      to: res.to, note: res.note,
    });
    loading.close();
    state.msgFiles = [...(state.msgFiles || []), { path: msgPath(msg.id), name: msg.id + '.json', sha: '', size: 0 }];
    const toText = res.to === '*' ? '所有人' : res.to.join('、');
    toast(`已分享给 ${toText}，对方打开「消息」点一下就能读`);
    await refreshMessages();
  } catch (e) {
    loading.close();
    toast(`分享失败：${(e && e.message) || e}`, { type: 'error', duration: 4200 });
  }
}

// ---------- 设置页 ----------
function buildSettings() {
  const page = els.settingsPage;
  page.innerHTML = '';
  const cfg = getGH();
  const builtin = hasBuiltinToken();
  let prefs = getPrefs();

  // ======== 1) 书库连接 ========
  const ownerIn = inputEl('text', cfg.owner, '例如 OblivionCH');
  const repoIn = inputEl('text', cfg.repo, '例如 yunyu-reader');
  const branchIn = inputEl('text', cfg.branch, 'main');
  const dirIn = inputEl('text', cfg.dir, 'books');
  const tokenIn = inputEl('password', cfg.token, 'github_pat_…');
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
    openExternal(GH.repoWebUrl(c));
  });

  async function saveAndTest() {
    const typedToken = tokenIn.value.trim();
    const builtinTok = builtin ? getBuiltinToken() : '';
    // 内置 Token 原样保留或清空时都继续用内置值，不把内置凭据写进 localStorage
    const keepBuiltin = !!builtin && (!typedToken || typedToken === builtinTok);
    const effectiveToken = keepBuiltin ? builtinTok : typedToken;
    const saved = normalizeGH({ owner: ownerIn.value, repo: repoIn.value, branch: branchIn.value || 'main', dir: dirIn.value || 'books', token: keepBuiltin ? '' : typedToken });
    const next = normalizeGH({ ...saved, token: effectiveToken });
    if (!next.owner || !next.repo) { settingsStatus = { kind: 'err', text: '请填写仓库所有者与仓库名' }; renderSettingsStatus(); return; }
    if (/[\s]/.test(next.owner) || /[\s]/.test(next.repo)) { settingsStatus = { kind: 'err', text: '所有者与仓库名不能包含空格' }; renderSettingsStatus(); return; }
    setGH(saved);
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
      const sizeTxt = info.sizeKb ? ` · 仓库约 ${formatBytes(info.sizeKb * 1024)}` : '';
      settingsStatus = { kind: next.token && info.canPush ? 'ok' : 'warn', text: `连接正常：${info.fullName}${info.private ? '（私有仓库）' : '（公开仓库）'} · ${perm} · 书库里 ${items.length} 本书${sizeTxt}` };
      state.gh = items.map(toBookFromGh);
      state.ghStatus = 'ok'; state.ghError = ''; state.ghCacheTs = Date.now(); state.ghFromCache = false; state.ghTruncated = false;
      setShelfCache(items);
      renderAll();
      if (next.token && getSyncCfg().enabled) syncNow().catch(() => {});
    } catch (e) {
      settingsStatus = { kind: 'err', text: (e && e.message) || '连接失败' };
      state.ghStatus = 'error'; state.ghError = settingsStatus.text;
      renderBanner(); renderRefreshBtn();
    } finally {
      saveBtn.disabled = false;
      renderSettingsStatus();
      updateSettingsLive();
      if (libSubEl) libSubEl.textContent = libSubText();
      if (libNameEl) libNameEl.textContent = libNameText();
    }
  }
  saveBtn.addEventListener('click', saveAndTest);
  tokenIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveAndTest(); });

  // 内置默认 Token 时：默认只显示一行连接状态，仓库地址 / Token 等收进「高级设置」
  const libNameText = () => `${getGH().owner}/${getGH().repo}`;
  const libSubText = () => {
    const c = getGH();
    return `${c.branch} 分支 · ${c.dir}/ · ${hasCustomToken() ? '使用自定义 Token' : '使用内置默认 Token'}`;
  };
  const libNameEl = builtin ? h('div', { class: 'lib-name', text: libNameText() }) : null;
  const libSubEl = builtin ? h('div', { class: 'lib-sub', text: libSubText() }) : null;
  const libSummary = builtin
    ? h('div', { class: 'lib-summary', id: 'set-lib-summary' }, h('span', { class: 'lib-dot' }), h('div', { class: 'lib-info' }, libNameEl, libSubEl))
    : null;
  const advWrap = h('div', { class: 'set-adv', id: 'set-adv' },
    h('div', { class: 'set-grid' },
      field('仓库所有者', ownerIn), field('仓库名', repoIn),
      field('分支', branchIn), field('书库目录', dirIn),
    ),
    field('GitHub Token（可选）', h('div', { class: 'in-wrap' }, tokenIn, eyeBtn)),
    h('p', { class: 'set-hint' }, builtin
      ? '已内置默认 Token，无需填写；填入自己的 Token 可覆盖。'
      : '公开仓库不填 Token 也能读；上传、改名、删除需要 Token（建议 Fine-grained，只勾选本仓库，Contents 读写即可）。Token 只保存在本机。'),
    // Token 创建页需要 GitHub 登录态，镜像无法代理，这里只写路径、不放外链
    builtin ? null : h('p', { class: 'set-hint', id: 'set-token-help', text: '创建 Token：GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens。' }),
  );
  let advOpen = !builtin;
  const advToggle = builtin
    ? h('button', { class: 'set-more', id: 'set-adv-toggle', type: 'button', 'aria-expanded': 'false', text: '高级设置' })
    : null;
  function setAdv(open) {
    advOpen = open;
    advWrap.hidden = !open;
    if (advToggle) {
      advToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      advToggle.textContent = open ? '收起高级设置' : '高级设置';
    }
    saveBtn.querySelector('span').textContent = open ? '保存并测试连接' : '测试连接';
  }
  if (advToggle) advToggle.addEventListener('click', () => setAdv(!advOpen));
  setAdv(advOpen);

  page.appendChild(h('section', { class: 'card set-card' },
    h('div', { class: 'ctitle' }, '书库连接', h('small', { text: '书库在 GitHub · 书本不进安装包' })),
    libSummary,
    h('p', { class: 'set-desc', text: '把书放进仓库的书库目录，就会出现在书架；子目录就是书架里的目录。' }),
    advWrap,
    h('div', { class: 'set-actions' }, saveBtn, openBtn),
    advToggle,
    statusEl, metaEl,
  ));

  // ======== 2) 账号与同步（用户名 + 阅读进度/书签云同步） ========
  const userNowEl = h('div', { class: 'set-meta', id: 'set-user-now' });
  const userBtn = h('button', { class: 'btn primary', type: 'button', id: 'set-user-btn', html: icon('user', 17) + '<span>设置用户名</span>' });
  userBtn.addEventListener('click', () => openUserDialog({ firstRun: false }));
  const userListEl = h('div', { class: 'user-list', id: 'set-user-list' });

  let syncCfg = getSyncCfg();
  const curUser = getUser();
  const syncRow = h('div', { class: 'rset-chips', id: 'set-sync-enabled' });
  const syncBtns = [['on', '开启'], ['off', '关闭']].map(([v, label]) => {
    const b = h('button', {
      class: `chip ${((v === 'on') === !!syncCfg.enabled) ? 'active' : ''}`, type: 'button', text: label, dataset: { v },
      onclick: () => {
        syncCfg = setSyncCfg({ enabled: v === 'on' });
        syncBtns.forEach(([vv, bb]) => bb.classList.toggle('active', (vv === 'on') === !!syncCfg.enabled));
        if (syncCfg.enabled && getGH().token) syncNow().catch(() => {});
        updateSyncUi();
      },
    });
    syncRow.appendChild(b);
    return [v, b];
  });
  const spaceIn = inputEl('text', syncCfg.space, 'default');
  spaceIn.id = 'set-sync-space';
  spaceIn.maxLength = 24;
  if (curUser) { spaceIn.disabled = true; spaceIn.title = '同步空间跟随用户名'; }
  const syncPathEl = h('div', { class: 'set-meta mono', id: 'set-sync-path' });
  const syncStatusEl = h('div', { class: 'set-meta', id: 'set-sync-status' });
  const syncSaveBtn = h('button', { class: 'btn primary', type: 'button', id: 'set-sync-save', html: icon('check', 17) + '<span>保存并立即同步</span>' });
  function syncPathText() {
    const sp = getUser() || ((spaceIn.value || '').trim());
    return `同步文件：${statePath(isValidSpace(sp) ? sp : 'default')}`;
  }
  syncPathEl.textContent = syncPathText();
  spaceIn.addEventListener('input', () => { syncPathEl.textContent = syncPathText(); });
  syncSaveBtn.addEventListener('click', async () => {
    const cur = getUser();
    const sp = cur || ((spaceIn.value || '').trim() || 'default');
    if (!cur && !isValidSpace(sp)) { toast('同步空间名只能包含中英文、数字、_ 和 -，最多 24 个字符', { type: 'error', duration: 3800 }); return; }
    syncCfg = setSyncCfg({ space: sp, enabled: true });
    spaceIn.value = cur || sp;
    syncBtns.forEach(([v, b]) => b.classList.toggle('active', v === 'on'));
    syncPathEl.textContent = syncPathText();
    const st = await syncNow();
    if (st && st.ok) toast(st.changed ? `已同步到 ${statePath(sp)}` : '已是最新，无需提交');
    else if (st && st.message) toast(`未同步：${st.message}`, { type: 'info', duration: 3800 });
  });

  // 导入后自动同步到我的上传区（默认关闭）
  const autoSyncRow = h('div', { class: 'rset-chips', id: 'set-autosync' });
  const autoSyncBtns = [['on', '自动同步'], ['off', '不自动同步']].map(([v, label]) => {
    const b = h('button', {
      class: `chip ${((v === 'on') === !!prefs.autoSyncLocal) ? 'active' : ''}`, type: 'button', text: label, dataset: { v },
      onclick: () => {
        prefs = setPrefs({ autoSyncLocal: v === 'on' });
        autoSyncBtns.forEach(([vv, bb]) => bb.classList.toggle('active', (vv === 'on') === !!prefs.autoSyncLocal));
      },
    });
    autoSyncRow.appendChild(b);
    return [v, b];
  });

  page.appendChild(h('section', { class: 'card set-card' },
    h('div', { class: 'ctitle' }, '账号与同步', h('small', { text: '个人上传区 · 阅读进度 · 书签' })),
    userNowEl,
    h('div', { class: 'set-actions' }, userBtn),
    h('p', { class: 'set-hint', text: '名字用于我的上传区、进度同步和分享署名。改名会一并迁移；其他设备也需要改成新名字。' }),
    userListEl,
    h('div', { class: 'set-sub' }),
    h('div', { class: 'set-subtitle', text: '阅读进度与书签' }),
    h('div', { class: 'set-inline' }, h('span', { class: 'rset-label inline', text: '云同步' }), syncRow),
    field('同步空间', spaceIn),
    h('p', { class: 'set-hint', text: curUser ? '同步空间跟随用户名。' : '同一个空间名共用一份进度；多人共用一个书库时，各用各的空间名，互不覆盖。' }),
    syncPathEl,
    h('div', { class: 'set-actions' }, syncSaveBtn),
    syncStatusEl,
    h('div', { class: 'set-sub' }),
    h('div', { class: 'set-subtitle', text: '本机文件同步' }),
    h('p', { class: 'set-desc slim', text: '默认关闭。开启后导入本机文件会自动上传到 books/_users/<用户名>/ 并合并本机记录（不留两份、多端可见）；同名不同内容自动改名，同内容跳过。仓库可被有权限的人读取，请勿同步敏感文件；单文件上限 95 MB。' }),
    h('div', { class: 'set-inline' }, h('span', { class: 'rset-label inline', text: '导入后自动同步' }), autoSyncRow),
  ));

  // ======== 3) 阅读与缓存（默认阅读偏好 + 离线缓存；H5 另有界面版式） ========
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

  const cacheRow = h('div', { class: 'rset-chips', id: 'set-cache-auto' });
  const cacheBtns = [['on', '自动缓存'], ['off', '不自动缓存']].map(([v, label]) => {
    const b = h('button', {
      class: `chip ${((v === 'on') === (prefs.autoCache !== false)) ? 'active' : ''}`, type: 'button', text: label, dataset: { v },
      onclick: () => {
        prefs = setPrefs({ autoCache: v === 'on' });
        cacheBtns.forEach(([vv, bb]) => bb.classList.toggle('active', (vv === 'on') === (prefs.autoCache !== false)));
      },
    });
    cacheRow.appendChild(b);
    return [v, b];
  });
  const cacheStatEl = h('div', { class: 'set-meta', id: 'set-cache-stats' });
  const cacheClearBtn = h('button', { class: 'btn soft', type: 'button', id: 'set-cache-clear', html: icon('trash', 16) + '<span>清除全部离线缓存</span>' });
  cacheClearBtn.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: '清除全部离线缓存？',
      message: '只删除本机缓存的副本，GitHub 书库与本机书架不受影响；之后打开需要联网重新读取。',
      confirmText: '清除', cancelText: '保留', danger: true, iconName: 'trash',
    });
    if (!ok) return;
    try { await cacheClear(); await refreshCacheKeys(); toast('已清除全部离线缓存'); }
    catch (e) { toast(`清除失败：${(e && e.message) || e}`, { type: 'error', duration: 3600 }); }
  });

  const readCard = h('section', { class: 'card set-card' },
    h('div', { class: 'ctitle' }, '阅读与缓存', h('small', { text: '默认偏好 · 离线阅读' })),
    h('div', { class: 'rset-label', text: '阅读主题' }), themeRow,
    h('div', { class: 'rset-row' }, h('span', { class: 'rset-label inline', text: '字号' }), fsMinus, fsVal, fsPlus),
    h('div', { class: 'rset-label', text: '翻页方式' }), flowRow,
    h('div', { class: 'set-sub' }),
    h('div', { class: 'set-subtitle', text: '离线缓存' }),
    h('p', { class: 'set-desc slim', text: '打开过的 GitHub 书会自动存一份，断网也能读；单本超过 80 MB 不自动缓存。' }),
    h('div', { class: 'set-inline' }, h('span', { class: 'rset-label inline', text: '自动缓存' }), cacheRow),
    cacheStatEl,
    h('div', { class: 'set-actions' }, cacheClearBtn),
  );
  // 界面版式只在 H5 浏览器里有意义：APK 恒为手机版式（且不存在桌面侧栏）
  let layoutBtns = null;
  let layoutNow = null;
  if (!IS_NATIVE) {
    const layoutRow = h('div', { class: 'rset-chips layout-chips', id: 'set-layout-chips' });
    layoutBtns = LAYOUTS.map((l) => {
      const b = h('button', { class: 'chip', type: 'button', text: l.name, dataset: { v: l.id }, title: l.hint, onclick: () => setLayoutPref(l.id) });
      layoutRow.appendChild(b);
      return [l.id, b];
    });
    layoutNow = h('div', { class: 'set-meta', id: 'set-layout-now' });
    readCard.appendChild(h('div', { class: 'set-sub' }));
    readCard.appendChild(h('div', { class: 'set-subtitle', text: '界面版式' }));
    readCard.appendChild(layoutRow);
    readCard.appendChild(layoutNow);
  }
  page.appendChild(readCard);

  // ======== 4) 记录、存储与关于 ========
  const histBtn = h('button', { class: 'btn soft', type: 'button', id: 'set-history-btn', html: icon('history', 16) + '<span>查看操作记录</span>' });
  histBtn.addEventListener('click', () => openHistorySheet());
  const hiddenBox = h('div', { class: 'hidden-box', id: 'set-hidden-box' });
  const storageEl = h('div', { class: 'set-storage', id: 'set-storage' });
  const techEl = h('div', { class: 'set-storage set-tech', id: 'set-tech' });
  page.appendChild(h('section', { class: 'card set-card about-card' },
    h('div', { class: 'ctitle' }, '记录与数据', h('small', { text: '本机数据只在这台设备' })),
    h('div', { class: 'set-actions' }, histBtn),
    h('p', { class: 'set-hint', text: '上传、发布、改名、移动、删除都可一键撤销；同步进度与分享消息不算在内。' }),
    hiddenBox,
    storageEl,
    h('details', { class: 'set-fold' },
      h('summary', { text: '技术信息' }),
      techEl,
    ),
    h('p', { class: 'set-hint', text: IS_NATIVE
      ? '卸载应用或在系统设置里清除应用数据，会同时清空本机书架、阅读进度与书签；GitHub 书库不受影响。'
      : '清除浏览器站点数据会同时清空本机书架、阅读进度与书签；GitHub 书库不受影响。' }),
    h('div', { class: 'set-sub' }),
    h('div', { class: 'about-row' },
      h('div', { class: 'about-logo', html: brandMark(44) }),
      h('div', null,
        h('div', { class: 'about-name', text: '云屿读书' }),
        h('div', { class: 'about-ver', text: `v${APP_VERSION} · ${IS_NATIVE ? 'Android 版' : 'H5 预览版'}` }),
      ),
    ),
    h('p', { class: 'set-desc slim', text: '只做「读」这件事的阅读器：书库在 GitHub，书本不随安装包分发，也能读本机文件。' }),
    h('p', { class: 'set-hint' }, '代码与书库：', h('a', { href: mirrorGithub(REPO_URL), target: '_blank', rel: 'noopener', title: '经 gh-proxy.com 镜像打开', text: 'github.com/OblivionCH/yunyu-reader（镜像）' })),
    h('div', { id: 'updater-body' }),
  ));

  setUi = { statusEl, metaEl, storageEl, techEl, syncPrefsUi, layoutBtns, layoutNow, syncStatusEl, cacheStatEl, cacheClearBtn, userNowEl, userBtn, userListEl, hiddenBox };
  renderSettingsStatus();
  renderHiddenBox();
  updateSettingsLive();
  updateLayoutUi();
}

/** 设置页「本机隐藏」：列出被隐藏的书并可恢复（只影响本机显示，云端/缓存都保留） */
function renderHiddenBox() {
  const box = setUi.hiddenBox;
  if (!box) return;
  box.innerHTML = '';
  const keys = Array.from(state.hidden);
  const head = h('div', { class: 'hidden-head' },
    h('span', { text: `本机隐藏 ${keys.length} 本（不删 GitHub 内容与缓存）` }),
  );
  if (keys.length > 1) {
    head.appendChild(h('button', { class: 'link-btn strong', type: 'button', text: '全部恢复', onclick: () => unhideAll() }));
  }
  box.appendChild(head);
  if (!keys.length) {
    box.appendChild(h('div', { class: 'hidden-empty', text: '没有隐藏的书。在 GitHub 书的「⋯」菜单里选「从本机书架隐藏」，只让这台设备不显示，云端与离线缓存都保留。' }));
    return;
  }
  keys.forEach((key) => {
    const b = findBook(key);
    const name = b ? b.title : (key.startsWith('gh:') ? basename(key.slice(3)) : key);
    const src = b ? (b.source === 'local' ? '本机' : b.personal ? '我的上传' : 'GitHub 书库') : '当前书架没有这本书';
    box.appendChild(h('div', { class: 'hidden-row' },
      h('span', { class: 'hidden-name', text: name, title: key }),
      h('span', { class: 'hidden-src', text: src }),
      h('button', { class: 'hidden-act', type: 'button', text: '恢复', onclick: () => unhideBook(key) }),
    ));
  });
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
  updateSyncUi();
  renderUserUi();
  renderHiddenBox();
  // 应用内更新面板（APK 阶段接入 updater.js 后才有 window.Updater）
  try { if (window.Updater && typeof window.Updater.render === 'function') window.Updater.render(); } catch { /* ignore */ }
  try {
    const size = state.local.reduce((s, b) => s + (b.size || 0), 0);
    let used = '';
    try {
      if (navigator.storage && navigator.storage.estimate) {
        const e = await navigator.storage.estimate();
        if (e && e.usage != null) used = formatBytes(e.usage);
      }
    } catch { /* ignore */ }
    let cs = { count: 0, size: 0 };
    try { cs = await cacheStats(); } catch { /* ignore */ }
    if (setUi.cacheStatEl) {
      setUi.cacheStatEl.textContent = cs.count
        ? `已缓存 ${cs.count} 本 · 共 ${formatBytes(cs.size)}（上限约 400 MB，超出后自动淘汰最旧的）`
        : '还没有离线缓存';
    }
    if (setUi.cacheClearBtn) setUi.cacheClearBtn.disabled = cs.count === 0;
    // 普通用户只看三项；其余技术细节收在「技术信息」折叠里
    const rows = [
      ['本机书架', `${state.local.length} 本${size ? ' · ' + formatBytes(size) : ''}`],
      ['离线缓存', `${cs.count} 本${cs.size ? ' · ' + formatBytes(cs.size) : ''}`],
    ];
    if (used) rows.push([IS_NATIVE ? '应用数据' : '数据占用', `${IS_NATIVE ? '已用约' : '站点已用约'} ${used}`]);
    const techRows = [
      ['本机书存放位置', IS_NATIVE ? '应用数据目录（IndexedDB）' : '浏览器 IndexedDB'],
      ['GitHub 书库', `${getGH().owner}/${getGH().repo} · ${getGH().dir}/`],
      ['当前用户', state.user ? `${state.user} · 个人上传区 books/${personalDir(state.user)}/` : '未设置'],
      ['同步文件', state.user ? `.reader/${state.user}/state.json` : `默认空间 .reader/${getSyncCfg().space}/state.json`],
      ['注册用户', `${Object.keys((state.registry && state.registry.users) || {}).length} 人 · .reader/_users.json`],
      ['分享消息', `${Object.keys(state.msgs || {}).length} 条 · 缓存于本机`],
      ['阅读进度与书签', IS_NATIVE ? '保存在本机应用数据' : '保存在本机浏览器存储（localStorage）'],
    ];
    setUi.storageEl.innerHTML = '';
    rows.forEach(([k, v]) => setUi.storageEl.appendChild(h('div', { class: 'kv' }, h('span', { class: 'kv-k', text: k }), h('span', { class: 'kv-v', text: v }))));
    if (setUi.techEl) {
      setUi.techEl.innerHTML = '';
      techRows.forEach(([k, v]) => setUi.techEl.appendChild(h('div', { class: 'kv' }, h('span', { class: 'kv-k', text: k }), h('span', { class: 'kv-v', text: v }))));
    }
  } catch { /* ignore */ }
}

function updateSyncUi() {
  const el = setUi.syncStatusEl;
  if (!el) return;
  const cfg = getSyncCfg();
  const st = getSyncStatus();
  if (!cfg.enabled) { el.textContent = '同步已关闭（进度与书签只保存在本机）'; return; }
  if (!getGH().token) { el.textContent = '还没有填写 Token：填写后即可把进度与书签同步到 GitHub'; return; }
  if (st && st.syncing) { el.textContent = '正在同步…'; return; }
  if (!st || !st.at) { el.textContent = '尚未同步'; return; }
  const when = formatRelTime(st.at);
  if (st.skipped) el.textContent = `最近：${st.message || '已跳过'}（${when}）`;
  else if (st.ok) el.textContent = `最近同步：${when} · ${st.message || '已同步'}${st.path ? ' · ' + st.path : ''}`;
  else el.textContent = `同步失败（${when}）：${st.message || '未知错误'}`;
}

boot().catch((e) => {
  console.error('boot failed', e);
  const box = document.getElementById('gh-banner');
  if (box) box.innerHTML = `<div class="banner err"><div class="banner-body"><div class="banner-title">页面初始化失败</div><div class="banner-text">${String((e && e.message) || e)}</div></div></div>`;
});
