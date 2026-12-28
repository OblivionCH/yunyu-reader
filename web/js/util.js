// 云屿读书 · 通用小工具（DOM / 存储 / 图标）

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

/** 创建元素：h('div', {class:'x', text:'hi', html:'<b>', onclick: fn, dataset:{k:v}}, child...) */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'html') el.innerHTML = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function debounce(fn, ms = 200) {
  let t = null;
  const wrapped = (...args) => {
    clearTimeout(t);
    t = setTimeout(() => { t = null; fn(...args); }, ms);
  };
  wrapped.cancel = () => clearTimeout(t);
  wrapped.flush = (...args) => { clearTimeout(t); t = null; fn(...args); };
  return wrapped;
}

export function rafThrottle(fn) {
  let ticking = false;
  let lastArgs = null;
  return (...args) => {
    lastArgs = args;
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => { ticking = false; fn(...lastArgs); });
  };
}

export function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/** 是否运行在 Capacitor 原生壳（APK）中；H5 / 本地预览 / E2E 均返回 false */
export function isNativeShell() {
  const c = typeof window !== 'undefined' ? window.Capacitor : null;
  return !!(c && typeof c.isNativePlatform === 'function' && c.isNativePlatform());
}

/** GitHub 镜像前缀：应用内的 GitHub 链接与文件下载统一走镜像，不走直链 */
export const GH_MIRROR = 'https://gh-proxy.com/';

/** 把 GitHub 链接改写为镜像地址（已镜像或非 GitHub 链接原样返回；不带 Token 的 API 地址不改，鉴权写入仍走官方） */
export function mirrorGithub(url) {
  const u = String(url || '');
  if (!/^https?:\/\//i.test(u) || u.startsWith(GH_MIRROR)) return u;
  if (/^https?:\/\/(?:www\.)?github\.com\//i.test(u) || /^https?:\/\/raw\.githubusercontent\.com\//i.test(u)) return GH_MIRROR + u;
  return u;
}

/** 打开外链：原生壳优先 Browser 插件，其次 _system 交给系统浏览器；H5 新标签页打开。GitHub 链接一律改走镜像 */
export function openExternal(url) {
  const u = mirrorGithub(String(url || ''));
  if (!/^https?:\/\//i.test(u)) return;
  if (isNativeShell()) {
    const c = window.Capacitor;
    const b = c && c.Plugins && (c.Plugins.Browser || c.Plugins.BrowserPlugin);
    if (b && typeof b.open === 'function') { try { b.open({ url: u }); return; } catch { /* 回退 */ } }
    try { window.open(u, '_system'); return; } catch { /* 回退 */ }
  }
  window.open(u, '_blank', 'noopener');
}

export function lsGet(key, def) {
  try {
    const raw = localStorage.getItem(key);
    if (raw == null) return def;
    return JSON.parse(raw);
  } catch { return def; }
}

export function lsSet(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); return true; } catch { return false; }
}

export function lsDel(key) {
  try { localStorage.removeItem(key); } catch { /* ignore */ }
}

// ---------- 图标（24×24 线性） ----------
const ICON_PATHS = {
  book: '<path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/>',
  sliders: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3"/><path d="M2 14h4M10 8h4M18 16h4"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>',
  more: '<circle cx="5" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.5" fill="currentColor" stroke="none"/>',
  'chevron-left': '<path d="m15 18-6-6 6-6"/>',
  'chevron-right': '<path d="m9 18 6-6-6-6"/>',
  'chevron-down': '<path d="m6 9 6 6 6-6"/>',
  'arrow-left': '<path d="M19 12H5"/><path d="m12 19-7-7 7-7"/>',
  bookmark: '<path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1z"/>',
  toc: '<path d="M8 6h13M8 12h13M8 18h13"/><circle cx="3.5" cy="6" r="1.1" fill="currentColor" stroke="none"/><circle cx="3.5" cy="12" r="1.1" fill="currentColor" stroke="none"/><circle cx="3.5" cy="18" r="1.1" fill="currentColor" stroke="none"/>',
  type: '<path d="M4 7V4h16v3"/><path d="M9 20h6"/><path d="M12 4v16"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  trash: '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M6 6l1 14h10l1-14"/><path d="M10 11v5M14 11v5"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  move: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 11v5M9.5 13.5 12 11l2.5 2.5"/>',
  check: '<path d="m4 12.5 5 5L20 6.5"/>',
  'cloud-up': '<path d="M12 13v8"/><path d="m8 17 4-4 4 4"/><path d="M20 16.5A4.5 4.5 0 0 0 17.5 8h-1.1A7 7 0 1 0 4 15.2"/>',
  import: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>',
  'folder-down': '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 10v6M9.5 13.5 12 16l2.5-2.5"/>',
  link: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  'eye-off': '<path d="M9.9 5.2A10.7 10.7 0 0 1 12 5c6.4 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.1M6.5 6.6A17.8 17.8 0 0 0 2 12s3.6 7 10 7a10 10 0 0 0 4.2-.9"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/><path d="m2 2 20 20"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><circle cx="12" cy="7.8" r="1" fill="currentColor" stroke="none"/>',
  wifi_off: '<path d="m2 2 20 20"/><path d="M8.5 16.5a5 5 0 0 1 7 0"/><path d="M5 12.9a10 10 0 0 1 4-2.4"/><path d="M15 10.5a10 10 0 0 1 4 2.4"/><path d="M2 9a15 15 0 0 1 4.2-2.8"/><path d="M10.7 6.1A15 15 0 0 1 22 9"/><circle cx="12" cy="20" r="1" fill="currentColor" stroke="none"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3.5 7 8.5 6 8.5-6"/>',
  share: '<circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="m8.3 10.8 7.4-4.3M8.3 13.2l7.4 4.3"/>',
  history: '<path d="M3 12a9 9 0 1 0 2.6-6.4"/><path d="M3 4v5h5"/><path d="M12 7.5V12l3 2"/>',
  send: '<path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4z"/>',
};

export function icon(name, size = 20, extraClass = '') {
  const p = ICON_PATHS[name] || '';
  return `<svg class="ic ${extraClass}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
}

/** 品牌图标：书页 + 岛弧（顶部栏与空状态使用）。渐变 id 每次唯一，避免多处引用同一 id 在隐藏视图里失效 */
let brandSeq = 0;
export function brandMark(size = 32) {
  const gid = 'yyg' + (++brandSeq);
  return `<svg width="${size}" height="${size}" viewBox="0 0 48 48" aria-hidden="true">
    <defs><linearGradient id="${gid}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4f86a8"/><stop offset="1" stop-color="#284f6b"/></linearGradient></defs>
    <rect width="48" height="48" rx="14" fill="url(#${gid})"/>
    <path d="M13 14.5c3.6-1.2 7-.6 11 1.6 4-2.2 7.4-2.8 11-1.6v18c-3.6-1.2-7-.6-11 1.6-4-2.2-7.4-2.8-11-1.6z" fill="rgba(255,255,255,.95)"/>
    <path d="M24 16.1v18" stroke="#3d6e8f" stroke-width="1.6" stroke-linecap="round"/>
    <path d="M11.5 36.4c4.2-2 8.4-2 12.5 0 4.1-2 8.3-2 12.5 0" fill="none" stroke="rgba(255,255,255,.85)" stroke-width="2" stroke-linecap="round"/>
  </svg>`;
}
