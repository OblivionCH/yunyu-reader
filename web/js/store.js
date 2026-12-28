// 云屿读书 · 本机状态存储（localStorage）：GitHub 配置、阅读偏好、进度、书签、书架缓存
import { lsGet, lsSet } from './util.js';
import { clamp } from './core.js';

const K = {
  gh: 'yy_reader_gh',
  prefs: 'yy_reader_prefs',
  progress: 'yy_reader_progress',
  marks: 'yy_reader_marks',
  cache: 'yy_reader_shelf_cache',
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

export function getGH() { return normalizeGH(lsGet(K.gh, {})); }
export function setGH(patch) { const next = normalizeGH({ ...getGH(), ...patch }); lsSet(K.gh, next); return next; }

// ---------- 阅读主题 ----------
export const THEMES = [
  { id: 'paper', name: '纸白', bg: '#fbf7ee', ink: '#2f2a22', sub: '#8b8070', panel: '#fffdf7', line: 'rgba(70,58,36,.13)', accent: '#9a5b25', dark: false },
  { id: 'sepia', name: '羊皮', bg: '#f3e7cf', ink: '#4a3a24', sub: '#8d7a5c', panel: '#f8efdc', line: 'rgba(74,58,36,.16)', accent: '#8a5a24', dark: false },
  { id: 'green', name: '护眼绿', bg: '#d7ead9', ink: '#22382a', sub: '#5f7a68', panel: '#e2f0e3', line: 'rgba(34,56,42,.14)', accent: '#2c6e49', dark: false },
  { id: 'night', name: '夜间', bg: '#1c1f24', ink: '#b9c0c9', sub: '#7d8794', panel: '#262a31', line: 'rgba(255,255,255,.1)', accent: '#7fb2d9', dark: true },
  { id: 'black', name: '纯黑', bg: '#000000', ink: '#9a9a9a', sub: '#6a6a6a', panel: '#101010', line: 'rgba(255,255,255,.12)', accent: '#8a8a8a', dark: true },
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

export const DEFAULT_PREFS = { theme: 'paper', fontSize: 18, lineHeight: 1.8, font: 'system', flow: 'paginated', pdfZoom: 1, layout: 'auto', columns: 1 };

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
  return p;
}

export function setPrefs(patch) {
  const next = { ...getPrefs(), ...patch };
  lsSet(K.prefs, next);
  return getPrefs();
}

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
  return all[key];
}

export function removeProgress(key) {
  const all = allProgress();
  if (key in all) { delete all[key]; lsSet(K.progress, all); }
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
  const all = allProgress();
  if (oldKey in all) {
    const v = { ...all[oldKey], ...patch };
    if (oldKey !== newKey) delete all[oldKey];
    all[newKey] = v;
    lsSet(K.progress, all);
  } else if (Object.keys(patch).length && newKey in all) {
    all[newKey] = { ...all[newKey], ...patch };
    lsSet(K.progress, all);
  }
  if (oldKey !== newKey) {
    const m = allMarks();
    if (m[oldKey]) {
      m[newKey] = (m[newKey] || []).concat(m[oldKey]);
      delete m[oldKey];
      lsSet(K.marks, m);
    }
  }
}

export function addMark(key, mark) {
  const all = allMarks();
  const list = all[key] || [];
  const item = { id: mark.id || `${Date.now()}_${Math.random().toString(16).slice(2, 8)}`, createdAt: Date.now(), ...mark };
  list.push(item);
  all[key] = list;
  lsSet(K.marks, all);
  return item;
}

export function removeMark(key, id) {
  const all = allMarks();
  const list = (all[key] || []).filter((m) => m.id !== id);
  if (list.length) all[key] = list; else delete all[key];
  lsSet(K.marks, all);
}

export function removeAllMarks(key) {
  const all = allMarks();
  if (key in all) { delete all[key]; lsSet(K.marks, all); }
}

// ---------- GitHub 书架缓存 ----------
export function getShelfCache() { return lsGet(K.cache, null); }
export function setShelfCache(items) { lsSet(K.cache, { ts: Date.now(), items }); }
