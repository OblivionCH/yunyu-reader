// 云屿读书 · 分享消息（仓库 .reader/_msg/<id>.json 当留言板，无后端、无账号）
// 一条消息一个文件（路径唯一，天然不冲突）；没有推送，靠打开/切回窗口与轮询拉取
import { MSG_ROOT, MSG_NOTE_MAX, filterMessages, uid, basename, dirname } from './core.js';
import { getGH, getUser, getMsgCache, setMsgCache } from './store.js';
import * as GH from './github.js';
import { opMessage } from './history.js';

export function msgPath(id) { return `${MSG_ROOT}/${id}.json`; }

/**
 * 根据书架刷新时拿到的消息文件列表，增量拉取新消息内容并清理已删除的消息。
 * 返回 { items, read, fetched }
 */
export async function loadMessages(cfg, msgFiles = []) {
  const cache = getMsgCache();
  const items = { ...cache.items };
  const known = new Set(msgFiles.map((f) => f.path));
  for (const id of Object.keys(items)) if (!known.has(msgPath(id))) delete items[id];
  let fetched = 0;
  for (const f of msgFiles) {
    const id = f.name.replace(/\.json$/, '');
    if (items[id]) continue;
    try {
      const r = await GH.readTextFileAt(cfg, f.path, cfg.branch);
      if (!r) continue;
      const m = JSON.parse(r.text);
      if (m && typeof m === 'object' && m.id) { items[m.id] = m; fetched++; }
    } catch { /* 单条坏消息忽略 */ }
  }
  const ids = Object.keys(items).sort((a, b) => (Number(items[b].createdAt) || 0) - (Number(items[a].createdAt) || 0));
  for (const id of ids.slice(200)) delete items[id];
  setMsgCache({ items, read: cache.read });
  return { items, read: new Set(cache.read), fetched };
}

/** 发送一条分享消息（需要 Token 与用户名） */
export async function sendShare({ book, to, note = '' }) {
  const cfg = getGH();
  const user = getUser();
  if (!user) throw new Error('请先设置用户名');
  if (!cfg.token) throw new Error('发消息需要 GitHub Token，请先到「设置」填写');
  const id = `${Date.now()}-${uid().slice(0, 6)}`;
  const toVal = Array.isArray(to) ? (to.length === 1 ? to[0] : to) : to;
  const msg = {
    id,
    from: user,
    to: toVal,
    type: 'share',
    note: String(note || '').trim().slice(0, MSG_NOTE_MAX),
    createdAt: Date.now(),
    book: {
      path: book.path || '',
      sha: book.sha || '',
      title: book.title || book.name || '',
      name: book.name || basename(book.path || ''),
      format: book.format || '',
      label: book.label || '',
    },
  };
  const toText = toVal === '*' ? '所有人' : (Array.isArray(toVal) ? toVal.join('、') : String(toVal));
  await GH.createTextFile(cfg, msgPath(id), JSON.stringify(msg, null, 2) + '\n', { message: opMessage(`分享：${user} → ${toText}`, user) });
  const cache = getMsgCache();
  cache.items[id] = msg;
  if (!cache.read.includes(id)) cache.read.push(id);
  setMsgCache(cache);
  return msg;
}

/** 当前用户可见的消息（带已读与“我发的”标记） */
export function visibleMessages(user, now = Date.now()) {
  const cache = getMsgCache();
  const read = new Set(cache.read);
  return filterMessages(Object.values(cache.items), user, now).map((m) => ({
    ...m,
    read: read.has(m.id),
    mine: String(m.from || '').toLowerCase() === String(user || '').toLowerCase(),
  }));
}

export function unreadCount(user) {
  if (!user) return 0;
  return visibleMessages(user).filter((m) => !m.read && !m.mine).length;
}

export function markRead(id) {
  const cache = getMsgCache();
  if (!cache.read.includes(id)) {
    cache.read.push(id);
    if (cache.read.length > 300) cache.read = cache.read.slice(-300);
    setMsgCache(cache);
  }
}

/** 消息里的书被移走/改名后，按 sha 在书架上找同内容文件；找不到返回 null */
export function resolveSharedBook(msg, books) {
  const b = (msg && msg.book) || {};
  const list = books || [];
  if (b.path) {
    const hit = list.find((x) => x.source === 'github' && x.path === b.path);
    if (hit) return hit;
  }
  if (b.sha) {
    const hit = list.find((x) => x.source === 'github' && x.sha && x.sha === b.sha);
    if (hit) return hit;
  }
  return null;
}

export { dirname };
