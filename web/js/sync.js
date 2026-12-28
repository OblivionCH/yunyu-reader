// 云屿读书 · 阅读进度与书签云同步
// 同步文件：仓库隐藏目录 .reader/<空间>/state.json（不在书架上显示、不进入安装包）
// 流程：读远端 → 与本机合并（LWW + 墓碑）→ 写回本机 → 有差异才提交；提交冲突时按最新 head 重新合并
import {
  getGH, getSyncCfg, buildLocalSyncState, applyMergedSyncState, getSyncStatus, setSyncStatus,
} from './store.js';
import { mergeSyncState, canonicalSyncState, emptySyncState, SYNC_VERSION } from './core.js';
import { readTextFileAt, syncTextFile } from './github.js';
import { debounce } from './util.js';

export const SYNC_ROOT = '.reader';

/** 同步文件路径：.reader/<空间>/state.json */
export function statePath(space) {
  return `${SYNC_ROOT}/${space}/state.json`;
}

/** 解析远端文本；非法 JSON 返回 null */
export function parseSyncState(text) {
  if (!text) return emptySyncState();
  try {
    const j = JSON.parse(text);
    if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
    return {
      version: Number(j.version) || SYNC_VERSION,
      updatedAt: Number(j.updatedAt) || 0,
      progress: j.progress && typeof j.progress === 'object' && !Array.isArray(j.progress) ? j.progress : {},
      marks: j.marks && typeof j.marks === 'object' && !Array.isArray(j.marks) ? j.marks : {},
    };
  } catch { return null; }
}

let running = null;
let queued = false;
let waiters = [];
let inited = false;
const listeners = new Set();

export function onSyncChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit(evt) {
  for (const fn of listeners) { try { fn(evt); } catch { /* ignore */ } }
}

const debounced = debounce(() => { syncNow({ reason: 'auto' }).catch(() => {}); }, 3000);

/** 本机状态变化后延迟推送（阅读中每翻一页都会触发，防抖 3 秒） */
export function scheduleSync() {
  const sc = getSyncCfg();
  if (sc.enabled && getGH().token) debounced();
}

function finish(st) {
  setSyncStatus(st);
  emit(st);
  return st;
}

/**
 * 同步一次（拉取 + 合并 + 必要时推送）。
 * 若已有同步在进行：排队再跑一轮（使用最新配置），调用方拿到的是排队那一轮的结果。
 * 返回 { ok, skipped?, changed?, at, path?, space?, message }
 */
export function syncNow() {
  if (running) {
    return new Promise((resolve) => {
      waiters.push(resolve);
      if (!queued) {
        queued = true;
        running.then(() => {
          queued = false;
          const ws = waiters;
          waiters = [];
          syncNow().then((st) => { for (const fn of ws) fn(st); });
        });
      }
    });
  }
  running = doSync().finally(() => { running = null; });
  return running;
}

async function doSync() {
  {
    const cfg = getGH();
    const sc = getSyncCfg();
    const skip = (reason, message) => finish({ ok: false, skipped: true, reason, message, at: Date.now() });
    if (!sc.enabled) return skip('disabled', '同步已关闭');
    if (!cfg.owner || !cfg.repo) return skip('no-repo', '还没有配置 GitHub 仓库');
    if (!cfg.token) return skip('no-token', '还没有填写 GitHub Token');
    const path = statePath(sc.space);
    setSyncStatus({ syncing: true, at: Date.now(), path, space: sc.space });
    emit({ syncing: true, path, space: sc.space });
    try {
      const remote = await readTextFileAt(cfg, path, cfg.branch);
      const remoteState = parseSyncState(remote ? remote.text : '');
      if (remoteState === null) throw new Error(`远端同步文件不是合法 JSON：${path}`);
      const merged = mergeSyncState(buildLocalSyncState(), remoteState, { now: Date.now() });
      applyMergedSyncState(merged);
      let changed = false;
      if (!remote || canonicalSyncState(merged) !== canonicalSyncState(remoteState)) {
        const res = await syncTextFile(cfg, path, JSON.stringify({ ...merged, updatedAt: Date.now() }), {
          message: `同步阅读进度（${sc.space}）`,
          merge: (remoteText) => {
            const r2 = parseSyncState(remoteText);
            if (r2 === null) throw new Error(`远端同步文件不是合法 JSON：${path}`);
            const m2 = mergeSyncState(buildLocalSyncState(), r2, { now: Date.now() });
            applyMergedSyncState(m2);
            const changed2 = !remoteText || canonicalSyncState(m2) !== canonicalSyncState(r2);
            return { text: JSON.stringify({ ...m2, updatedAt: Date.now() }), changed: changed2 };
          },
        });
        if (res && res.text) {
          const finalState = parseSyncState(res.text);
          if (finalState) applyMergedSyncState(finalState);
        }
        changed = !res || !res.unchanged;
      }
      return finish({
        ok: true, skipped: false, changed, at: Date.now(), path, space: sc.space,
        message: changed ? '已同步到 GitHub' : '已是最新',
      });
    } catch (e) {
      return finish({
        ok: false, skipped: false, at: Date.now(), path, space: sc.space,
        message: (e && e.message) || '同步失败',
      });
    }
  }
}

/** 初始化：监听本机状态变更（防抖推送）与网络恢复 */
export function initSync() {
  if (inited || typeof window === 'undefined') return;
  inited = true;
  window.addEventListener('yy:state', () => scheduleSync());
  window.addEventListener('online', () => { if (getSyncCfg().enabled && getGH().token) syncNow().catch(() => {}); });
}

export { getSyncStatus };
