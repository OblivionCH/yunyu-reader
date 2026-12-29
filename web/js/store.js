// 云屿读书 · 本机状态存储（localStorage）：GitHub 配置、阅读偏好、进度、书签、书架缓存、同步配置
import { lsGet, lsSet, lsDel } from './util.js';
import { clamp, normalizeSpace, normalizeUser, SYNC_VERSION, emptySyncState } from './core.js';

const K = {
  gh: 'yy_reader_gh',
  prefs: 'yy_reader_prefs',
  progress: 'yy_reader_progress',
  marks: 'yy_reader_marks',
  cache: 'yy_reader_shelf_cache',
  sync: 'yy_reader_sync',
  tomb: 'yy_reader_tomb',
  syncStatus: 'yy_reader_sync_status',
  user: 'yy_reader_user',
  registry: 'yy_reader_registry',
  msgs: 'yy_reader_msgs',
  hidden: 'yy_reader_hidden',
};

export const DEFAULT_GH = { owner: 'OblivionCH', repo: 'yunyu-reader', branch: 'main', dir: 'books', token: '' };

export function normalizeGH(cfg) {
  const c = { ...DEFAULT_GH, ...(cfg || {}) };
  c.owner = String(c.owner || '').trim();
  c.repo = String(c.repo || '').trim();
  c.branch = String(c.branch || '').trim() || 'main';
  c.dir = String(c.dir || '').trim().replace(/^\/+|\/+$/g, '') || 'books';
  c.token = String(c.token || '').trim();
  return c;
}

// 内置默认 Token（仅 APK 打包时由 app.js 从 local-token.js 注入；H5 版为空）
let BUILTIN_TOKEN = '';
export function setBuiltinToken(t) { BUILTIN_TOKEN = String(t || '').trim(); }
export function hasBuiltinToken() { return !!BUILTIN_TOKEN; }
export function getBuiltinToken() { return BUILTIN_TOKEN; }
/** 本机是否保存过用户自己填写的 Token（用于区分内置默认 Token 与自定义 Token） */
export function hasCustomToken() { return !!normalizeGH(lsGet(K.gh, {})).token; }
export function getGH() {
  const c = normalizeGH(lsGet(K.gh, {}));
  if (!c.token && BUILTIN_TOKEN) c.token = BUILTIN_TOKEN; // 本机未填 Token 时用内置凭据
  return c;
}
export function setGH(patch) { const next = normalizeGH({ ...getGH(), ...patch }); lsSet(K.gh, next); return next; }

// ---------- 阅读主题 ----------
export const THEMES = [
  { id: 'paper', name: '纸白', bg: '#fbf7ee', ink: '#2f2a22', sub: '#766b5c', panel: '#fffdf7', line: 'rgba(70,58,36,.13)', accent: '#9a5b25', dark: false },
  { id: 'sepia', name: '羊皮', bg: '#f3e7cf', ink: '#4a3a24', sub: '#77634a', panel: '#f8efdc', line: 'rgba(74,58,36,.16)', accent: '#8a5a24', dark: false },
  { id: 'green', name: '护眼绿', bg: '#d7ead9', ink: '#22382a', sub: '#48614f', panel: '#e2f0e3', line: 'rgba(34,56,42,.14)', accent: '#2c6e49', dark: false },
  { id: 'night', name: '夜间', bg: '#1c1f24', ink: '#b9c0c9', sub: '#93a0af', panel: '#262a31', line: 'rgba(255,255,255,.1)', accent: '#7fb2d9', dark: true },
  { id: 'black', name: '纯黑', bg: '#000000', ink: '#9a9a9a', sub: '#8a8a8a', panel: '#101010', line: 'rgba(255,255,255,.12)', accent: '#8a8a8a', dark: true },
];

export function themeOf(id) { return THEMES.find((t) => t.id === id) || THEMES[0]; }

export const FONTS = [
  { id: 'system', name: '系统', stack: '-apple-system, BlinkMacSystemFont, "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif' },
  { id: 'song', name: '宋体', stack: '"Songti SC", "STSong", "SimSun", "Noto Serif CJK SC", "Source Han Serif SC", serif' },
  { id: 'kai', name: '楷体', stack: '"Kaiti SC", "STKaiti", "KaiTi", "Kaiti TC", serif' },
  { id: 'hei', name: '黑体', stack: '"PingFang SC", "Heiti SC", "Microsoft YaHei", "Noto Sans CJK SC", "Source Han Sans SC", sans-serif' },
];

export function fontOf(id) { return FONTS.find((f) => f.id === id) || FONTS[0]; }

// ---------- 界面版式（一套代码，三种形态） ----------
// auto：窄屏（手机 / APK）手机版式，宽屏（≥1024px）桌面版式；phone：强制手机版式（电脑上以手机框显示，测 H5 用）；desktop：强制桌面版式
export const LAYOUTS = [
  { id: 'auto', name: '自动', hint: '窄屏手机版式 · 宽屏（≥1024px）桌面版式' },
  { id: 'phone', name: '手机版式', hint: '430~480px 手机框，在电脑上测试手机 H5' },
  { id: 'desktop', name: '桌面版式', hint: '左侧栏 + 多列书架 + 更宽的阅读区' },
];
export const DESKTOP_MIN_WIDTH = 1024;

export function resolveLayout(pref, width) {
  if (pref === 'phone' || pref === 'desktop') return pref;
  const w = width != null ? width : (typeof window !== 'undefined' ? window.innerWidth : 0);
  return w >= DESKTOP_MIN_WIDTH ? 'desktop' : 'phone';
}

export function layoutOf(pref) { return LAYOUTS.find((l) => l.id === pref) || LAYOUTS[0]; }

/** 当前生效的版式是否桌面（由 app.js 写在 <html data-layout="..."> 上） */
export function isDesktopLayout() {
  return typeof document !== 'undefined' && document.documentElement.dataset.layout === 'desktop';
}

export const DEFAULT_PREFS = { theme: 'paper', fontSize: 18, lineHeight: 1.8, font: 'system', flow: 'paginated', pdfZoom: 1, layout: 'auto', columns: 1, autoCache: true, autoSyncLocal: false };

export function getPrefs() {
  const p = { ...DEFAULT_PREFS, ...(lsGet(K.prefs, {}) || {}) };
  p.fontSize = clamp(Math.round(Number(p.fontSize) || 18), 14, 32);
  p.lineHeight = clamp(Number(p.lineHeight) || 1.8, 1.3, 2.2);
  p.pdfZoom = clamp(Number(p.pdfZoom) || 1, 0.5, 3);
  if (!THEMES.some((t) => t.id === p.theme)) p.theme = 'paper';
  if (!FONTS.some((f) => f.id === p.font)) p.font = 'system';
  if (!['paginated', 'scrolled'].includes(p.flow)) p.flow = 'paginated';
  if (!LAYOUTS.some((l) => l.id === p.layout)) p.layout = 'auto';
  p.columns = Number(p.columns) === 2 ? 2 : 1;
  p.autoCache = p.autoCache !== false;
  p.autoSyncLocal = p.autoSyncLocal === true;
  return p;
}

export function setPrefs(patch) {
  const next = { ...getPrefs(), ...patch };
  lsSet(K.prefs, next);
  return getPrefs();
}

// ---------- 变更通知（云同步监听） ----------
function notifyState() {
  try { if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('yy:state')); } catch { /* ignore */ }
}

// 删除墓碑：只记录 GitHub 书（gh: 前缀）；本机书进度不上传，无需墓碑
function getTomb() {
  const t = lsGet(K.tomb, {}) || {};
  return { progress: t.progress || {}, marks: t.marks || {} };
}
function saveTomb(t) { lsSet(K.tomb, t); }

// ---------- 阅读进度 ----------
export function allProgress() { return lsGet(K.progress, {}) || {}; }

export function getProgress(key) { return allProgress()[key] || null; }

export function setProgress(key, data) {
  const all = allProgress();
  all[key] = { ...(all[key] || {}), ...data, updatedAt: Date.now() };
  // 控制体积：最多保留最近 200 本
  const keys = Object.keys(all);
  if (keys.length > 200) {
    keys.sort((a, b) => (all[a].updatedAt || 0) - (all[b].updatedAt || 0));
    for (const k of keys.slice(0, keys.length - 200)) delete all[k];
  }
  lsSet(K.progress, all);
  if (String(key).startsWith('gh:')) {
    const t = getTomb();
    if (key in t.progress) { delete t.progress[key]; saveTomb(t); }
  }
  notifyState();
  return all[key];
}

export function removeProgress(key) {
  const all = allProgress();
  if (key in all) {
    delete all[key];
    lsSet(K.progress, all);
    if (String(key).startsWith('gh:')) {
      const t = getTomb();
      t.progress[key] = Date.now();
      saveTomb(t);
    }
    notifyState();
  }
}

export function recentProgress(limit = 12) {
  return Object.entries(allProgress())
    .map(([key, v]) => ({ key, ...v }))
    .filter((x) => x && x.updatedAt)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, limit);
}

// ---------- 书签 ----------
export function allMarks() { return lsGet(K.marks, {}) || {}; }
export function getMarks(key) { return (allMarks()[key] || []).slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)); }

/** 书籍 key 变化（GitHub 重命名/移动）时迁移进度与书签；key 不变时只合并 patch 到进度 */
export function migrateKey(oldKey, newKey, patch = {}) {
  const now = Date.now();
  const isGh = String(oldKey).startsWith('gh:');
  let changed = false;
  const all = allProgress();
  if (oldKey in all) {
    const v = { ...all[oldKey], ...patch, updatedAt: now };
    if (oldKey !== newKey) {
      delete all[oldKey];
      if (isGh) { const t = getTomb(); t.progress[oldKey] = now; saveTomb(t); }
    }
    all[newKey] = v;
    lsSet(K.progress, all);
    changed = true;
  } else if (Object.keys(patch).length && newKey in all) {
    all[newKey] = { ...all[newKey], ...patch, updatedAt: now };
    lsSet(K.progress, all);
    changed = true;
  }
  if (oldKey !== newKey) {
    const m = allMarks();
    if (m[oldKey]) {
      const moved = (m[newKey] || []).concat(m[oldKey].map((x) => ({ ...x, updatedAt: now })));
      m[newKey] = moved;
      delete m[oldKey];
      lsSet(K.marks, m);
      changed = true;
    }
  }
  if (changed) notifyState();
}

export function addMark(key, mark) {
  const all = allMarks();
  const list = all[key] || [];
  const now = Date.now();
  const item = { id: mark.id || `${now}_${Math.random().toString(16).slice(2, 8)}`, createdAt: now, updatedAt: now, ...mark };
  list.push(item);
  all[key] = list;
  lsSet(K.marks, all);
  notifyState();
  return item;
}

export function removeMark(key, id) {
  const all = allMarks();
  const list = (all[key] || []).filter((m) => m.id !== id);
  const removed = list.length !== (all[key] || []).length;
  if (list.length) all[key] = list; else delete all[key];
  lsSet(K.marks, all);
  if (removed && String(key).startsWith('gh:')) {
    const t = getTomb();
    t.marks[id] = Date.now();
    saveTomb(t);
  }
  if (removed) notifyState();
}

export function removeAllMarks(key) {
  const all = allMarks();
  if (key in all) {
    const list = all[key] || [];
    delete all[key];
    lsSet(K.marks, all);
    if (String(key).startsWith('gh:')) {
      const t = getTomb();
      const now = Date.now();
      for (const m of list) if (m && m.id) t.marks[m.id] = now;
      saveTomb(t);
    }
    notifyState();
  }
}

// ---------- 云同步：本机状态 ↔ 同步状态 ----------
/** 把本机进度/书签（仅 GitHub 书）+ 删除墓碑整理成可上传的同步状态 */
export function buildLocalSyncState() {
  const tomb = getTomb();
  const progress = {};
  for (const [key, rec] of Object.entries(allProgress())) {
    if (!key.startsWith('gh:') || !rec) continue;
    progress[key] = { ...rec, updatedAt: Number(rec.updatedAt) || 0 };
  }
  for (const [key, ts] of Object.entries(tomb.progress)) {
    if (!key.startsWith('gh:') || progress[key]) continue;
    progress[key] = { deleted: true, updatedAt: Number(ts) || 0 };
  }
  const marks = {};
  for (const [bookKey, list] of Object.entries(allMarks())) {
    if (!bookKey.startsWith('gh:')) continue;
    for (const m of list || []) {
      if (!m || !m.id) continue;
      marks[m.id] = { ...m, bookKey, updatedAt: Number(m.updatedAt) || Number(m.createdAt) || 0 };
    }
  }
  for (const [id, ts] of Object.entries(tomb.marks)) {
    if (marks[id]) continue;
    marks[id] = { id, deleted: true, updatedAt: Number(ts) || 0 };
  }
  return { version: SYNC_VERSION, updatedAt: 0, progress, marks };
}

/** 把合并后的同步状态写回本机（仅处理 gh: 前缀；本机书数据保持不动） */
export function applyMergedSyncState(merged) {
  if (!merged) return;
  const tomb = getTomb();
  const allP = allProgress();
  let pChanged = false;
  for (const [key, rec] of Object.entries(merged.progress || {})) {
    if (!key.startsWith('gh:') || !rec) continue;
    if (rec.deleted) {
      if (key in allP) { delete allP[key]; pChanged = true; }
    } else {
      const clean = { ...rec }; delete clean.deleted;
      const cur = allP[key];
      if (!cur || JSON.stringify(cur) !== JSON.stringify(clean)) {
        if (!cur || (Number(clean.updatedAt) || 0) >= (Number(cur.updatedAt) || 0)) { allP[key] = clean; pChanged = true; }
      }
    }
  }
  if (pChanged) lsSet(K.progress, allP);
  const newTombP = {};
  for (const [key, rec] of Object.entries(merged.progress || {})) {
    if (key.startsWith('gh:') && rec && rec.deleted) newTombP[key] = Number(rec.updatedAt) || 0;
  }

  const allM = allMarks();
  let mChanged = false;
  const findId = (id) => {
    for (const [bk, list] of Object.entries(allM)) {
      const idx = (list || []).findIndex((m) => m && m.id === id);
      if (idx >= 0) return { bk, idx };
    }
    return null;
  };
  for (const [id, rec] of Object.entries(merged.marks || {})) {
    if (!rec) continue;
    if (rec.deleted) {
      const pos = findId(id);
      if (pos) {
        const list = allM[pos.bk];
        list.splice(pos.idx, 1);
        if (!list.length) delete allM[pos.bk];
        mChanged = true;
      }
    } else if (String(rec.bookKey || '').startsWith('gh:')) {
      const clean = { ...rec }; delete clean.bookKey; delete clean.deleted;
      const pos = findId(id);
      if (!pos) {
        allM[clean.bookKey] = (allM[clean.bookKey] || []).concat([clean]);
        mChanged = true;
      } else if (pos.bk !== clean.bookKey) {
        const list = allM[pos.bk];
        list.splice(pos.idx, 1);
        if (!list.length) delete allM[pos.bk];
        allM[clean.bookKey] = (allM[clean.bookKey] || []).concat([clean]);
        mChanged = true;
      } else {
        const cur = allM[pos.bk][pos.idx];
        if (JSON.stringify(cur) !== JSON.stringify(clean) && (Number(clean.updatedAt) || 0) >= (Number(cur.updatedAt) || 0)) {
          allM[pos.bk][pos.idx] = clean;
          mChanged = true;
        }
      }
    }
  }
  if (mChanged) lsSet(K.marks, allM);
  const newTombM = {};
  for (const [id, rec] of Object.entries(merged.marks || {})) {
    if (rec && rec.deleted) newTombM[id] = Number(rec.updatedAt) || 0;
  }
  tomb.progress = newTombP;
  tomb.marks = newTombM;
  saveTomb(tomb);
}

// ---------- 云同步配置与状态 ----------
// 同步空间跟随用户名（.reader/<用户名>/state.json）；未设置用户名时沿用旧的空间名（默认 default）
export const DEFAULT_SYNC = { enabled: true, space: 'default' };

export function getSyncCfg() {
  const raw = lsGet(K.sync, {}) || {};
  const user = getUser();
  return {
    enabled: raw.enabled !== false,
    space: user || normalizeSpace(raw.space || 'default'),
  };
}

export function setSyncCfg(patch = {}) {
  const next = { ...getSyncCfg(), ...patch };
  next.enabled = next.enabled !== false;
  // 设置了用户名后空间名由用户名决定；未设置时才允许手动指定
  next.space = getUser() ? getUser() : normalizeSpace(next.space);
  lsSet(K.sync, next);
  return next;
}

export function getSyncStatus() { return lsGet(K.syncStatus, null); }
export function setSyncStatus(st) { lsSet(K.syncStatus, st); }

// ---------- 当前用户名（= 个人上传区目录 = 同步空间） ----------
export function getUser() {
  const u = normalizeUser(lsGet(K.user, ''));
  return u;
}

export function setUser(name) {
  const u = normalizeUser(name);
  if (u) lsSet(K.user, u); else lsDel(K.user);
  return u;
}

// ---------- 用户注册表缓存（.reader/_users.json 的最近一次内容） ----------
export function getRegistryCache() {
  const raw = lsGet(K.registry, null);
  if (!raw || typeof raw !== 'object' || !raw.users) return { version: 1, users: {} };
  return raw;
}
export function setRegistryCache(reg) {
  if (reg && typeof reg === 'object' && reg.users) lsSet(K.registry, reg);
}

// ---------- 本机隐藏（只在这台设备的书架不显示；不删 GitHub、不删缓存） ----------
export function getHiddenKeys() {
  const raw = lsGet(K.hidden, []);
  return Array.isArray(raw) ? Array.from(new Set(raw.filter((k) => typeof k === 'string' && k))) : [];
}
export function setHiddenKeys(keys) {
  lsSet(K.hidden, Array.from(new Set((keys || []).filter((k) => typeof k === 'string' && k))));
}

// ---------- 分享消息缓存（.reader/_msg/*.json 的内容 + 本机已读） ----------
export function getMsgCache() {
  const raw = lsGet(K.msgs, null) || {};
  return {
    items: raw.items && typeof raw.items === 'object' && !Array.isArray(raw.items) ? raw.items : {},
    read: Array.isArray(raw.read) ? raw.read : [],
  };
}
export function setMsgCache({ items, read }) {
  lsSet(K.msgs, { items: items || {}, read: read || [] });
}

// ---------- GitHub 书架缓存 ----------
export function getShelfCache() { return lsGet(K.cache, null); }
export function setShelfCache(items) { lsSet(K.cache, { ts: Date.now(), items }); }
