// 云屿读书 · 操作记录与撤销
// 每次上传 / 发布 / 重命名 / 移动 / 删除都是一个只改书库目录的提交；撤销 = 在当前 head 上反向应用该提交的改动（生成新提交）
import { computeUndoEntries } from './core.js';
import * as GH from './github.js';

/** 提交信息里附带用户名（放在正文 trailer，便于追溯与展示） */
export function opMessage(text, user) {
  const u = String(user || '').trim();
  return u ? `${text}\n\nYunyu-User: ${u}` : String(text || '');
}

export function parseOpUser(message, fallback = '') {
  const m = /\nYunyu-User:\s*(.+)/.exec(String(message || ''));
  return m ? m[1].trim() : (fallback || '');
}

/**
 * 列出可撤销的操作（最近 limit 条）：
 * 只保留「改动文件全部位于书库目录内」的提交 —— 这样会自动过滤掉同步进度（.reader/）、分享消息、CI、初始提交等非业务提交。
 */
export async function listOps(cfg, { limit = 20 } = {}) {
  const commits = await GH.listCommits(cfg, { path: cfg.dir, perPage: Math.min(50, Math.max(limit * 2, 20)) });
  const prefix = cfg.dir ? `${cfg.dir}/` : '';
  const ops = [];
  // 并发读取提交详情（每批 5 个），避免 20 次串行请求让「操作记录」转圈太久
  const BATCH = 5;
  for (let i = 0; i < commits.length && ops.length < limit; i += BATCH) {
    const batch = commits.slice(i, i + BATCH);
    const details = await Promise.all(batch.map((c) => GH.getCommit(cfg, c.sha).catch(() => null)));
    for (let j = 0; j < batch.length && ops.length < limit; j++) {
      const c = batch[j];
      const detail = details[j];
      if (!detail) continue;
      const files = detail.files || [];
      if (!files.length || !detail.parents || !detail.parents.length) continue;
      if (!files.every((f) => f.filename && f.filename.startsWith(prefix))) continue;
      ops.push({
        sha: c.sha,
        message: detail.message || '',
        firstLine: String(detail.message || '').split('\n')[0],
        user: parseOpUser(detail.message, detail.authorName || detail.authorLogin || ''),
        author: detail.authorName || detail.authorLogin || '',
        date: detail.date || c.date || '',
        files: files.map((f) => ({ filename: f.filename, status: f.status, previous: f.previous_filename || '' })),
      });
    }
  }
  return ops;
}

/**
 * 撤销一次操作：生成一个新提交反向应用 sha 的改动。
 * 返回 { commit, applied, skipped: [{path, reason}], paths: [{path, sha}] }
 */
export async function undoOp(cfg, sha, user = '') {
  const detail = await GH.getCommit(cfg, sha);
  if (!detail.parents || !detail.parents.length) throw new Error('这是仓库的第一次提交，无法撤销');
  const parentSha = detail.parents[0].sha;
  const [parentTree, commitTree] = await Promise.all([
    GH.getCommitTree(cfg, parentSha),
    GH.getCommitTree(cfg, sha),
  ]);
  let applied = 0;
  let skipped = [];
  let paths = [];
  let empty = false;
  let res = null;
  try {
    res = await GH.commitEntries(cfg, opMessage(`撤销：${String(detail.message || '').split('\n')[0]}`, user), async (head) => {
      const headTree = await GH.getTreeBySha(cfg, head.tree.sha);
      const plan = computeUndoEntries(parentTree, commitTree, headTree, cfg.dir);
      skipped = plan.skipped;
      applied = plan.entries.length;
      paths = plan.entries;
      if (!plan.entries.length) {
        const e = new Error('没有可撤销的变更（文件可能已被后续操作改回或删除）');
        e.kind = 'empty';
        throw e;
      }
      return plan.entries.map((e) => ({ path: e.path, mode: '100644', type: 'blob', sha: e.sha }));
    });
  } catch (e) {
    if (e && e.kind === 'empty') empty = true;
    else throw e;
  }
  return { commit: res ? res.sha : '', treeSha: (res && res.tree && res.tree.sha) || '', applied, skipped, paths, empty };
}
