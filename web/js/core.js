// 云屿读书 · 纯逻辑核心（不依赖 DOM，浏览器与 Node 单测共用）

// ---------- 格式识别 ----------
const FORMAT_TABLE = {
  epub: { format: 'epub', label: 'EPUB', kind: 'epub', supported: true },
  pdf: { format: 'pdf', label: 'PDF', kind: 'pdf', supported: true },
  txt: { format: 'txt', label: 'TXT', kind: 'text', supported: true },
  md: { format: 'md', label: 'MD', kind: 'doc', supported: true },
  markdown: { format: 'md', label: 'MD', kind: 'doc', supported: true },
  html: { format: 'html', label: 'HTML', kind: 'doc', supported: true },
  htm: { format: 'html', label: 'HTML', kind: 'doc', supported: true },
  png: { format: 'image', label: '图片', kind: 'image', supported: true },
  jpg: { format: 'image', label: '图片', kind: 'image', supported: true },
  jpeg: { format: 'image', label: '图片', kind: 'image', supported: true },
  webp: { format: 'image', label: '图片', kind: 'image', supported: true },
  gif: { format: 'image', label: '图片', kind: 'image', supported: true },
  // 已识别、暂不支持打开（会显示在书架上并提示）
  mobi: { format: 'mobi', label: 'MOBI', kind: 'pending', supported: false, note: 'MOBI 是 Kindle 私有格式，建议先转换为 EPUB 再导入' },
  azw3: { format: 'azw3', label: 'AZW3', kind: 'pending', supported: false, note: 'AZW3 是 Kindle 私有格式，建议先转换为 EPUB 再导入' },
  azw: { format: 'azw3', label: 'AZW3', kind: 'pending', supported: false, note: 'AZW 是 Kindle 私有格式，建议先转换为 EPUB 再导入' },
  fb2: { format: 'fb2', label: 'FB2', kind: 'pending', supported: false, note: 'FB2 将在后续版本支持' },
  cbz: { format: 'cbz', label: 'CBZ', kind: 'pending', supported: false, note: 'CBZ 漫画包将在后续版本支持' },
  cbr: { format: 'cbr', label: 'CBR', kind: 'pending', supported: false, note: 'CBR 漫画包将在后续版本支持' },
  djvu: { format: 'djvu', label: 'DJVU', kind: 'pending', supported: false, note: 'DJVU 暂不支持' },
  docx: { format: 'docx', label: 'DOCX', kind: 'pending', supported: false, note: 'DOCX 将在后续版本支持，可先另存为 PDF 或 TXT' },
  doc: { format: 'doc', label: 'DOC', kind: 'pending', supported: false, note: 'DOC 暂不支持，可先另存为 DOCX 或 PDF' },
  rtf: { format: 'rtf', label: 'RTF', kind: 'pending', supported: false, note: 'RTF 暂不支持，可先另存为 TXT' },
};

export function extOf(name) {
  const m = /\.([A-Za-z0-9]+)\s*$/.exec(String(name || ''));
  return m ? m[1].toLowerCase() : '';
}

/** 返回 {format,label,kind,supported,note?} 或 null（不认识的扩展名） */
export function detectFormat(name) {
  const meta = FORMAT_TABLE[extOf(name)];
  return meta ? { ...meta } : null;
}

export const SUPPORTED_ACCEPT = '.epub,.pdf,.txt,.md,.markdown,.html,.htm,.png,.jpg,.jpeg,.webp,.gif';

export function bookTitle(name) {
  const s = String(name || '').replace(/\.[A-Za-z0-9]+\s*$/, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s || String(name || '未命名');
}

// ---------- 路径 ----------
export function dirname(path) {
  const p = String(path || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const i = p.lastIndexOf('/');
  return i < 0 ? '' : p.slice(0, i);
}

export function basename(path) {
  const p = String(path || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const i = p.lastIndexOf('/');
  return i < 0 ? p : p.slice(i + 1);
}

export function normalizeFolder(folder) {
  const segs = String(folder || '').replace(/\\/g, '/').split('/').map((s) => s.trim()).filter((s) => s && s !== '.');
  const clean = [];
  for (const s of segs) {
    if (s === '..') { clean.pop(); continue; }
    clean.push(s);
  }
  return clean.join('/');
}

export function joinPath(dir, name) {
  const d = normalizeFolder(dir);
  const n = String(name || '').replace(/^\/+/, '');
  return d ? `${d}/${n}` : n;
}

/** 校验单段文件名（不允许路径分隔符与 Windows 非法字符）。返回 {ok,name,error} */
export function sanitizeName(raw) {
  let name = String(raw || '').trim();
  if (!name) return { ok: false, name: '', error: '名称不能为空' };
  if (/[\\/:*?"<>|]/.test(name)) return { ok: false, name, error: '名称不能包含 \\ / : * ? " < > | 等字符' };
  if (/[\x00-\x1f]/.test(name)) return { ok: false, name, error: '名称包含不可见控制字符' };
  if (/^\.+$/.test(name)) return { ok: false, name, error: '名称不能只有点号' };
  if (name.length > 120) return { ok: false, name, error: '名称过长（最多 120 个字符）' };
  return { ok: true, name, error: '' };
}

/** 重命名时：如果用户没写扩展名，自动补上原扩展名 */
export function withSameExt(inputName, oldName) {
  const ext = extOf(oldName);
  const name = String(inputName || '').trim();
  if (!ext) return name;
  if (extOf(name) === ext) return name;
  return `${name}.${ext}`;
}

/** 书库目录中应忽略的相对路径（_ 或 . 开头的段、根级 README.md） */
export function isIgnoredPath(rel) {
  const p = String(rel || '').replace(/\\/g, '/');
  if (!p) return true;
  if (p === 'README.md') return true;
  return p.split('/').some((seg) => seg.startsWith('.') || seg.startsWith('_'));
}

/** 解析 GitHub git/trees?recursive=1 的返回，取出书库目录下的书 */
export function parseTree(tree, shelfDir = 'books') {
  const dir = normalizeFolder(shelfDir);
  const prefix = dir ? `${dir}/` : '';
  const out = [];
  for (const e of (tree && tree.tree) || []) {
    if (!e || e.type !== 'blob' || !e.path) continue;
    if (prefix && !e.path.startsWith(prefix)) continue;
    const rel = prefix ? e.path.slice(prefix.length) : e.path;
    if (!rel || isIgnoredPath(rel)) continue;
    const info = detectFormat(rel);
    if (!info) continue;
    out.push({
      path: rel,
      folder: dirname(rel),
      name: basename(rel),
      size: Number(e.size) || 0,
      sha: e.sha || '',
      format: info.format,
      label: info.label,
      kind: info.kind,
      supported: info.supported,
      note: info.note || '',
    });
  }
  out.sort((a, b) => (a.folder || '').localeCompare(b.folder || '', 'zh-Hans-CN') || a.name.localeCompare(b.name, 'zh-Hans-CN'));
  return out;
}

// ---------- 文本解码 ----------
function tryDecode(label, bytes, fatal = false) {
  try { return new TextDecoder(label, { fatal }).decode(bytes); } catch { return null; }
}

/** 自动识别编码：BOM → UTF-16 嗅探 → 严格 UTF-8 → GB18030 */
export function decodeText(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const b = bytes;
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) {
    return { text: tryDecode('utf-8', b.subarray(3)) ?? '', encoding: 'UTF-8 (BOM)' };
  }
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) {
    return { text: tryDecode('utf-16le', b.subarray(2)) ?? '', encoding: 'UTF-16 LE' };
  }
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) {
    return { text: tryDecode('utf-16be', b.subarray(2)) ?? '', encoding: 'UTF-16 BE' };
  }
  // 无 BOM 的 UTF-16 嗅探：前 512 字节中零字节比例很高
  const n = Math.min(b.length, 512);
  if (n >= 8) {
    let evenZero = 0, oddZero = 0;
    for (let i = 0; i < n; i++) { if (b[i] === 0) { if (i % 2 === 0) evenZero++; else oddZero++; } }
    if (oddZero / n > 0.3 && evenZero / n < 0.05) {
      const t = tryDecode('utf-16le', b);
      if (t != null) return { text: t, encoding: 'UTF-16 LE' };
    }
    if (evenZero / n > 0.3 && oddZero / n < 0.05) {
      const t = tryDecode('utf-16be', b);
      if (t != null) return { text: t, encoding: 'UTF-16 BE' };
    }
  }
  const utf8 = tryDecode('utf-8', b, true);
  if (utf8 != null) return { text: utf8.replace(/^\ufeff/, ''), encoding: 'UTF-8' };
  for (const enc of ['gb18030', 'gbk', 'big5']) {
    const t = tryDecode(enc, b);
    if (t != null) return { text: t, encoding: enc === 'gb18030' ? 'GB18030 / GBK' : enc.toUpperCase() };
  }
  return { text: new TextDecoder().decode(b), encoding: '未知' };
}

// ---------- TXT 分章 ----------
const CN_NUM = '0-9０-９零〇○一二三四五六七八九十百千万两';
const RE_CHAPTER = new RegExp(`^第[${CN_NUM}]{1,8}[章节回卷部篇集话折幕]`);
const RE_SPECIAL = /^(序章|序言|自序|楔子|引子|前言|后记|尾声|终章|番外[0-9一二三四五六七八九十]*|附录[0-9一二三四五六七八九十]*|Chapter\s+\d+|Prologue|Epilogue|Part\s+\d+)/i;

export function isChapterTitle(line) {
  const t = String(line || '').trim();
  if (!t || t.length > 34) return false;
  if (/[。！？!?；;，,、]$/.test(t)) return false;
  if (RE_CHAPTER.test(t)) return true;
  if (RE_SPECIAL.test(t)) {
    // 允许「序章 标题」这类带副标题的写法，但不能像正文句子
    if (RE_SPECIAL.test(t) && t.length <= 30) return true;
  }
  return false;
}

const MAX_SECTION = 6000;

function splitLongSection(title, text, out) {
  if (text.length <= MAX_SECTION) { out.push({ title, text }); return; }
  let rest = text;
  let idx = 1;
  while (rest.length > MAX_SECTION) {
    let cut = rest.lastIndexOf('\n', MAX_SECTION);
    if (cut < MAX_SECTION * 0.5) cut = MAX_SECTION;
    out.push({ title: idx === 1 ? title : `${title} · ${idx}`, text: rest.slice(0, cut).trim() });
    rest = rest.slice(cut).replace(/^\n+/, '');
    idx++;
  }
  if (rest.trim()) out.push({ title: `${title} · ${idx}`, text: rest.trim() });
}

/** 把整本 TXT 切成 [{title,text}] 小节：先按章节标题，过长再按段落切到 ≤6000 字 */
export function buildSections(rawText) {
  const text = String(rawText || '').replace(/\r\n?/g, '\n').replace(/^\ufeff/, '');
  const lines = text.split('\n');
  const raw = [];
  let cur = { title: '', lines: [] };
  for (const line of lines) {
    if (isChapterTitle(line)) {
      raw.push(cur);
      cur = { title: line.trim(), lines: [] };
    } else {
      cur.lines.push(line);
    }
  }
  raw.push(cur);
  const sections = [];
  for (const s of raw) {
    const body = s.lines.join('\n').replace(/^\n+|\n+$/g, '');
    if (!s.title) {
      if (!body.trim()) continue;
      splitLongSection('开篇', body, sections);
    } else {
      splitLongSection(s.title, body, sections);
    }
  }
  if (!sections.length) return [{ title: '全文', text: text.trim() }];
  return sections;
}

// ---------- 进度/书签云同步：纯逻辑（合并、墓碑、规范化比较） ----------
// 同步状态结构：{ version, updatedAt, progress: {bookKey: record}, marks: {markId: record} }
// 记录带 updatedAt；删除用墓碑 { deleted: true, updatedAt }；同一 key 以 updatedAt 大者为准（LWW）
export const SYNC_VERSION = 1;
export const SYNC_TOMB_TTL = 60 * 24 * 3600 * 1000; // 墓碑保留 60 天，过期清理

/** 同步空间名：允许中英文、数字、下划线、连字符，1~24 个字符（会作为目录名 .reader/<空间>/） */
export function isValidSpace(s) {
  return /^[A-Za-z0-9_\-\u4e00-\u9fa5]{1,24}$/.test(String(s || ''));
}

export function normalizeSpace(raw) {
  const s = String(raw || '').trim();
  return isValidSpace(s) ? s : 'default';
}

export function emptySyncState() {
  return { version: SYNC_VERSION, updatedAt: 0, progress: {}, marks: {} };
}

function mergeRecordMap(a, b) {
  const ka = a && typeof a === 'object' ? a : {};
  const kb = b && typeof b === 'object' ? b : {};
  const out = {};
  for (const key of new Set([...Object.keys(ka), ...Object.keys(kb)])) {
    const ra = ka[key], rb = kb[key];
    if (ra && rb) {
      const ta = Number(ra.updatedAt) || 0, tb = Number(rb.updatedAt) || 0;
      out[key] = tb > ta ? rb : ra; // 时间相同保留本机
    } else {
      out[key] = ra || rb;
    }
  }
  return out;
}

function pruneTombstones(map, now, ttl) {
  const out = {};
  for (const [k, v] of Object.entries(map)) {
    if (!v) continue;
    if (v.deleted && now - (Number(v.updatedAt) || 0) > ttl) continue;
    out[k] = v;
  }
  return out;
}

/**
 * 合并本机与远端的同步状态（幂等，可重复调用）：
 * - 同一本书的进度 / 同一个书签按 updatedAt 大者胜出
 * - 删除墓碑同样按时间比较，过期墓碑被清理
 */
export function mergeSyncState(local, remote, opts = {}) {
  const now = Number(opts.now) || Date.now();
  const ttl = opts.tombTtl != null ? opts.tombTtl : SYNC_TOMB_TTL;
  const l = local || emptySyncState();
  const r = remote || emptySyncState();
  return {
    version: SYNC_VERSION,
    updatedAt: Math.max(Number(l.updatedAt) || 0, Number(r.updatedAt) || 0),
    progress: pruneTombstones(mergeRecordMap(l.progress, r.progress), now, ttl),
    marks: pruneTombstones(mergeRecordMap(l.marks, r.marks), now, ttl),
  };
}

/** 只比较内容（不含顶层 updatedAt），用于判断远端是否需要新提交 */
export function canonicalSyncState(state) {
  const s = state || emptySyncState();
  const sortObj = (o) => {
    const out = {};
    for (const k of Object.keys(o || {}).sort()) {
      const v = o[k];
      if (v && typeof v === 'object') {
        const sorted = {};
        for (const kk of Object.keys(v).sort()) sorted[kk] = v[kk];
        out[k] = sorted;
      } else out[k] = v;
    }
    return out;
  };
  return JSON.stringify({
    version: Number(s.version) || SYNC_VERSION,
    progress: sortObj(s.progress),
    marks: sortObj(s.marks),
  });
}

// ---------- 其他工具 ----------
export function formatBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(v < 10240 ? 1 : 0)} KB`;
  if (v < 1024 * 1024 * 1024) return `${(v / 1024 / 1024).toFixed(v < 10 * 1024 * 1024 ? 1 : 0)} MB`;
  return `${(v / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function hashStr(s) {
  let h = 0x811c9dc5;
  const str = String(s || '');
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export const COVER_PALETTES = [
  ['#2f5d7c', '#4f8ea8'], ['#5b4a7a', '#8a6fa8'], ['#2f6b5e', '#5fa08b'], ['#7a4b3a', '#b07a5a'],
  ['#3d4e6b', '#6d84a8'], ['#6b5a2f', '#a8904f'], ['#4a3f5e', '#7a6a96'], ['#3f5c4a', '#6f9478'],
];

export function coverPalette(seed) {
  const pal = COVER_PALETTES[hashStr(seed) % COVER_PALETTES.length];
  return { from: pal[0], to: pal[1] };
}

export function formatRelTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  const diff = now.getTime() - ts;
  if (diff < 60 * 1000) return '刚刚';
  if (diff < 3600 * 1000) return `${Math.floor(diff / 60000)} 分钟前`;
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return `${Math.floor(diff / 3600000)} 小时前`;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return '昨天';
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日`;
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

export function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }

export function percentText(p) { return `${Math.round(clamp(Number(p) || 0, 0, 1) * 100)}%`; }

export function uid(prefix = '') {
  const rnd = (typeof crypto !== 'undefined' && crypto.getRandomValues)
    ? Array.from(crypto.getRandomValues(new Uint8Array(8))).map((x) => x.toString(16).padStart(2, '0')).join('')
    : Math.random().toString(16).slice(2, 18);
  return prefix + rnd;
}

export function bytesToBase64(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < b.length; i += chunk) {
    bin += String.fromCharCode.apply(null, b.subarray(i, i + chunk));
  }
  if (typeof btoa === 'function') return btoa(bin);
  return Buffer.from(b).toString('base64');
}

export function base64ToBytes(b64) {
  const clean = String(b64 || '').replace(/\s+/g, '');
  if (typeof atob === 'function') {
    const bin = atob(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(clean, 'base64'));
}

/** 给同目录下已存在的名字生成「xxx (2).ext」 */
export function uniqueName(name, existsSet) {
  if (!existsSet.has(name)) return name;
  const ext = extOf(name);
  const base = ext ? name.slice(0, -(ext.length + 1)) : name;
  for (let i = 2; i < 1000; i++) {
    const cand = ext ? `${base} (${i}).${ext}` : `${base} (${i})`;
    if (!existsSet.has(cand)) return cand;
  }
  return `${base} (${Date.now()}).${ext || 'bin'}`;
}
