// 云屿读书 · 本机书架（IndexedDB）：books 存元数据，files 存原始字节（Blob）
import { detectFormat, bookTitle, uid, uniqueName, sanitizeName, normalizeFolder } from './core.js';

const DB_NAME = 'yunyu-reader';
const DB_VER = 1;
let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('当前环境不支持 IndexedDB')); return; }
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('books')) db.createObjectStore('books', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('打开本机数据库失败'));
  });
  return dbPromise;
}

function reqP(req) {
  return new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('本机数据库写入失败'));
    tx.onabort = () => reject(tx.error || new Error('本机数据库操作被中止'));
  });
}

/** 全部本机书元数据（按加入时间倒序） */
export async function listLocal() {
  const db = await openDB();
  const tx = db.transaction('books', 'readonly');
  const all = await reqP(tx.objectStore('books').getAll());
  return all.map((m) => ({ ...m, folder: m.folder || '' })).sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
}

/**
 * 批量导入本机书。entries: [{ file: File|Blob, name, folder }]
 * 返回 { added: meta[], skipped: [{name, reason}] }
 */
export async function importLocal(entries) {
  const db = await openDB();
  const existing = await listLocal();
  const folders = new Map(); // folder → Set(names)
  for (const m of existing) {
    if (!folders.has(m.folder)) folders.set(m.folder, new Set());
    folders.get(m.folder).add(m.name);
  }
  const added = [];
  const skipped = [];
  const tx = db.transaction(['books', 'files'], 'readwrite');
  const bStore = tx.objectStore('books');
  const fStore = tx.objectStore('files');
  const now = Date.now();
  let i = 0;
  for (const ent of entries) {
    const rawName = String(ent.name || (ent.file && ent.file.name) || '').trim();
    const info = detectFormat(rawName);
    const nm = sanitizeName(rawName);
    if (!info) { skipped.push({ name: rawName, reason: '不支持的格式' }); continue; }
    if (!info.supported) { skipped.push({ name: rawName, reason: info.note || '暂不支持的格式' }); continue; }
    if (!nm.ok) { skipped.push({ name: rawName, reason: nm.error }); continue; }
    const folder = normalizeFolder(ent.folder || '');
    if (!folders.has(folder)) folders.set(folder, new Set());
    const set = folders.get(folder);
    const useName = uniqueName(nm.name, set);
    set.add(useName);
    const meta = {
      id: uid('b_'),
      name: useName,
      folder,
      format: info.format,
      label: info.label,
      kind: info.kind,
      size: ent.file.size || 0,
      title: info.format === 'image' ? bookTitle(useName) || '图片' : bookTitle(useName),
      addedAt: now + i,
      updatedAt: now + i,
    };
    i++;
    bStore.put(meta);
    fStore.put({ id: meta.id, blob: ent.file instanceof Blob ? ent.file : new Blob([ent.file]), type: ent.file.type || '' });
    added.push(meta);
  }
  await txDone(tx);
  return { added, skipped };
}

/** 读取本机书字节 */
export async function getLocalBytes(id) {
  const db = await openDB();
  const tx = db.transaction('files', 'readonly');
  const rec = await reqP(tx.objectStore('files').get(id));
  if (!rec || !rec.blob) throw new Error('本机文件不存在，可能已被浏览器清理，请重新导入');
  return new Uint8Array(await rec.blob.arrayBuffer());
}

export async function getLocal(id) {
  const db = await openDB();
  const tx = db.transaction('books', 'readonly');
  const rec = await reqP(tx.objectStore('books').get(id));
  return rec || null;
}

/** 修改元数据（重命名 / 移动 / 改标题） */
export async function updateLocal(id, patch) {
  const db = await openDB();
  const tx = db.transaction('books', 'readwrite');
  const store = tx.objectStore('books');
  const rec = await reqP(store.get(id));
  if (!rec) throw new Error('本机书不存在');
  const next = { ...rec, ...patch, updatedAt: Date.now() };
  if (patch.folder !== undefined) next.folder = normalizeFolder(patch.folder);
  if (patch.name !== undefined) {
    next.name = patch.name;
    next.title = bookTitle(patch.name) || next.title;
  }
  store.put(next);
  await txDone(tx);
  return next;
}

export async function deleteLocalMany(ids) {
  const db = await openDB();
  const tx = db.transaction(['books', 'files'], 'readwrite');
  const b = tx.objectStore('books');
  const f = tx.objectStore('files');
  for (const id of ids) { b.delete(id); f.delete(id); }
  await txDone(tx);
}

export async function deleteLocal(id) { await deleteLocalMany([id]); }

export async function localStats() {
  const db = await openDB();
  const tx = db.transaction('books', 'readonly');
  const all = await reqP(tx.objectStore('books').getAll());
  const size = all.reduce((s, m) => s + (m.size || 0), 0);
  return { count: all.length, size };
}
