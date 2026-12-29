// 云屿读书 · GitHub 书库访问层
// 读：Git Trees API 列书单；文件字节多候选源（gh-proxy 镜像 / jsDelivr → contents API / raw 直链兜底）
// 写：Git Data API（blobs → trees → commits → refs），每次操作生成一个 commit
import {
  joinPath, parseTree, bytesToBase64, base64ToBytes, basename,
  isValidUser, parseUserRegistry, registryHas, registryAdd, registryRemove, sameUser, personalDir,
} from './core.js';
import { sleep, mirrorGithub } from './util.js';

const API = 'https://api.github.com';
const TIMEOUT_MS = 20000;

export class GhError extends Error {
  constructor(message, status = 0, kind = '') {
    super(message);
    this.name = 'GhError';
    this.status = status;
    this.kind = kind;
  }
}

function enc(s) { return encodeURIComponent(String(s)); }

function headers(token, extra) {
  const h = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(extra || {}) };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

function friendly(status, body, what) {
  const txt = String(body || '');
  if (status === 401) return 'Token 无效或已过期，请到设置里重新检查';
  if (status === 403) {
    if (/rate limit/i.test(txt)) return 'GitHub API 请求达到频率上限，请稍后再试（填写 Token 可把额度提升到每小时 5000 次）';
    return 'Token 权限不足：需要对该仓库拥有 Contents 读写权限（Fine-grained Token 选 Read and write）';
  }
  if (status === 404) return `${what}失败：仓库或路径不存在（若是私有仓库，请确认已填写有权限的 Token）`;
  if (status === 409) return '仓库是空的：请先在 GitHub 上创建一次初始提交（或上传任意文件）';
  if (status === 413) return '文件过大，超出 GitHub 接口单文件限制（约 100 MB）';
  if (status === 422) return '操作冲突或参数无效，请重试';
  if (status === 429) return '请求过于频繁，请稍后再试';
  return `${what}失败：GitHub 返回 ${status}`;
}

async function api(cfg, route, { method = 'GET', body, accept, retries = 0, what = '请求' } = {}) {
  const url = route.startsWith('http') ? route : API + route;
  let lastErr = null;
  for (let i = 0; i <= retries; i++) {
    let res;
    try {
      res = await fetch(url, {
        method,
        headers: headers(cfg.token, accept ? { Accept: accept } : null),
        body: body !== undefined ? JSON.stringify(body) : undefined,
        cache: 'no-store',
      });
    } catch (e) {
      lastErr = new GhError('网络连接失败：无法访问 GitHub，请检查网络后重试', 0, 'network');
      if (i < retries) { await sleep(500 * (i + 1)); continue; }
      throw lastErr;
    }
    if (res.ok) return res;
    const text = await res.text().catch(() => '');
    const err = new GhError(friendly(res.status, text, what), res.status);
    // 只对 5xx / 429 自动重试 GET
    if (method === 'GET' && i < retries && (res.status >= 500 || res.status === 429)) { await sleep(600 * (i + 1)); lastErr = err; continue; }
    throw err;
  }
  throw lastErr;
}

const repoPath = (cfg) => `/repos/${enc(cfg.owner)}/${enc(cfg.repo)}`;
const refPath = (cfg) => `${repoPath(cfg)}/git/ref/heads/${enc(cfg.branch)}`;
const contentsPath = (cfg, full, raw = false) => `${repoPath(cfg)}/contents/${full.split('/').map(enc).join('/')}?ref=${enc(cfg.branch)}${raw ? '&_=' + Date.now() : ''}`;

/** 仓库基本信息：是否私有、是否有写权限 */
export async function getRepoInfo(cfg) {
  const res = await api(cfg, repoPath(cfg), { what: '读取仓库', retries: 1 });
  const j = await res.json();
  return {
    fullName: j.full_name,
    private: !!j.private,
    canPush: j.permissions ? !!j.permissions.push : true,
    defaultBranch: j.default_branch,
    htmlUrl: j.html_url,
    sizeKb: j.size || 0,
  };
}

/** 列出书库目录下的书（相对书库目录的路径）；user 给定时额外包含该用户的个人上传区 */
export async function listShelf(cfg, { user = '' } = {}) {
  const url = `${repoPath(cfg)}/git/trees/${enc(cfg.branch)}?recursive=1`;
  const res = await api(cfg, url, { what: '读取书库', retries: 1 });
  const json = await res.json();
  const msgPrefix = '.reader/_msg/';
  const msgFiles = [];
  for (const e of (json.tree || [])) {
    if (e && e.type === 'blob' && e.path && e.path.startsWith(msgPrefix) && e.path.endsWith('.json')) {
      msgFiles.push({ path: e.path, name: basename(e.path), sha: e.sha || '', size: Number(e.size) || 0 });
    }
  }
  // 注意：按分支名查 git/trees 时，接口返回的 sha 是分支头提交（commit）SHA，而不是树对象 SHA
  return { items: parseTree(json, cfg.dir, { user }), truncated: !!json.truncated, msgFiles, headSha: json.sha || '' };
}

/** 查询书库内某个相对路径的文件（返回 {sha,size}|null|{dir:true}） */
export async function statFile(cfg, relPath) {
  const full = joinPath(cfg.dir, relPath);
  return getFileSha(cfg, full);
}

function withTimeout(url, opts, ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  return fetch(url, { ...opts, signal: ctrl.signal }).finally(() => clearTimeout(timer));
}

/** 读取一本 GitHub 书的字节：按候选源逐个尝试 */
export async function fetchBookBytes(cfg, relPath, onAttempt) {
  const full = joinPath(cfg.dir, relPath);
  const pathEnc = full.split('/').map(enc).join('/');
  const branch = enc(cfg.branch);
  const repo = `${enc(cfg.owner)}/${enc(cfg.repo)}`;
  const apiRaw = `${API}/repos/${repo}/contents/${pathEnc}?ref=${branch}`;
  const rawUrl = `https://raw.githubusercontent.com/${repo}/${branch}/${pathEnc}`;
  const cands = [];
  // 先走镜像（gh-proxy 实时转发 raw、jsDelivr CDN），官方直链只作最后兜底
  cands.push({ name: 'gh-proxy 镜像', url: mirrorGithub(rawUrl), accept: null, auth: false });
  cands.push({ name: 'jsDelivr CDN', url: `https://cdn.jsdelivr.net/gh/${repo}@${branch}/${pathEnc}`, accept: null, auth: false });
  if (cfg.token) cands.push({ name: 'GitHub API', url: apiRaw, accept: 'application/vnd.github.raw+json', auth: true });
  cands.push({ name: 'raw.githubusercontent.com', url: rawUrl, accept: null, auth: false });
  if (!cfg.token) cands.push({ name: 'GitHub API', url: apiRaw, accept: 'application/vnd.github.raw+json', auth: true });

  const errors = [];
  for (const c of cands) {
    if (typeof onAttempt === 'function') onAttempt(c.name);
    try {
      const h = {};
      if (c.accept) h.Accept = c.accept;
      if (c.auth && cfg.token) h.Authorization = `Bearer ${cfg.token}`;
      const res = await withTimeout(c.url, { headers: h, cache: 'no-store' }, TIMEOUT_MS);
      if (!res.ok) { errors.push(`${c.name}: HTTP ${res.status}`); continue; }
      const buf = await res.arrayBuffer();
      if (!buf || buf.byteLength === 0) { errors.push(`${c.name}: 空响应`); continue; }
      return buf;
    } catch (e) {
      errors.push(`${c.name}: ${e && e.name === 'AbortError' ? '超时' : '连接失败'}`);
    }
  }
  throw new GhError(`无法读取《${basename(relPath)}》：所有下载源均失败（${errors.join('；')}）`, 0, 'fetch');
}

async function getFileSha(cfg, full) {
  // 200 → blob sha；404 → null（不存在）
  const res = await fetch(API + contentsPath(cfg, full), { headers: headers(cfg.token), cache: 'no-store' });
  if (res.status === 404) return null;
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new GhError(friendly(res.status, t, '查询文件'), res.status);
  }
  const j = await res.json();
  if (Array.isArray(j)) return { dir: true, sha: null };
  return { sha: j.sha, size: j.size };
}

/** 核心：基于最新 head 生成 tree → commit → 快进 ref；冲突自动重试 3 次（导出供撤销等复用） */
export async function commitEntries(cfg, message, buildEntries) {
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const refRes = await api(cfg, refPath(cfg), { what: '读取分支' });
    const ref = await refRes.json();
    const headSha = ref.object && ref.object.sha;
    if (!headSha) throw new GhError('读取分支失败：返回缺少 commit', 0);
    const commitRes = await api(cfg, `${repoPath(cfg)}/git/commits/${headSha}`, { what: '读取提交' });
    const commit = await commitRes.json();
    const entries = await buildEntries(commit);
    const treeRes = await api(cfg, `${repoPath(cfg)}/git/trees`, { method: 'POST', body: { base_tree: commit.tree.sha, tree: entries }, what: '写入目录树' });
    const tree = await treeRes.json();
    const commitRes2 = await api(cfg, `${repoPath(cfg)}/git/commits`, { method: 'POST', body: { message, tree: tree.sha, parents: [headSha] }, what: '创建提交' });
    const newCommit = await commitRes2.json();
    try {
      await api(cfg, `${repoPath(cfg)}/git/refs/heads/${enc(cfg.branch)}`, { method: 'PATCH', body: { sha: newCommit.sha, force: false }, what: '更新分支' });
      return newCommit;
    } catch (e) {
      lastErr = e;
      if (e instanceof GhError && (e.status === 422 || e.status === 409) && attempt < 2) {
        await sleep(400 * (attempt + 1));
        continue;
      }
      throw e;
    }
  }
  throw lastErr || new GhError('提交冲突，请重试', 422);
}

function requireToken(cfg) {
  if (!cfg.token) throw new GhError('还没有填写 GitHub Token。请先到「设置」填写有该仓库 Contents 读写权限的 Token', 401, 'no-token');
  if (!cfg.owner || !cfg.repo) throw new GhError('还没有配置 GitHub 仓库，请先到「设置」填写', 0, 'no-repo');
}

/** 提交返回的新树 SHA（提交后书架刷新用它校验，避免目录树接口短暂返回旧树） */
function treeOf(commit) {
  return (commit && commit.tree && commit.tree.sha) || '';
}

/** 上传一本到书库目录下的 relPath（已存在则报 409，不覆盖） */
export async function uploadBook(cfg, relPath, bytes, { message } = {}) {
  requireToken(cfg);
  const full = joinPath(cfg.dir, relPath);
  if (!bytes || !bytes.byteLength) throw new GhError('文件内容为空', 0);
  if (bytes.byteLength > 95 * 1024 * 1024) throw new GhError('文件超过 95 MB，GitHub 接口无法一次提交，请压缩或拆分后再上传', 413);
  const exist = await getFileSha(cfg, full);
  if (exist && exist.sha) throw new GhError(`目标位置已存在同名文件：${full.slice(cfg.dir.length + 1)}`, 409, 'exists');
  if (exist && exist.dir) throw new GhError('目标位置已存在同名目录', 409, 'exists');
  const blobRes = await api(cfg, `${repoPath(cfg)}/git/blobs`, { method: 'POST', body: { content: bytesToBase64(bytes), encoding: 'base64' }, what: '上传文件内容' });
  const blob = await blobRes.json();
  const commit = await commitEntries(cfg, message || `上传 ${basename(full)}`, () => [{ path: full, mode: '100644', type: 'blob', sha: blob.sha }]);
  return { commit: commit.sha, treeSha: treeOf(commit), path: full, sha: blob.sha };
}

/** 移动 / 重命名：同一个 blob 换路径，原子提交，不重传内容 */
export async function moveBook(cfg, oldRel, newRel, { message } = {}) {
  requireToken(cfg);
  const fullOld = joinPath(cfg.dir, oldRel);
  const fullNew = joinPath(cfg.dir, newRel);
  if (fullOld === fullNew) return { unchanged: true };
  const src = await getFileSha(cfg, fullOld);
  if (!src || !src.sha) throw new GhError('原文件不存在，可能已被其他地方修改，请刷新书架后重试', 404);
  const dst = await getFileSha(cfg, fullNew);
  if (dst && (dst.sha || dst.dir)) throw new GhError(`目标位置已有同名文件或目录：${fullNew.slice(cfg.dir.length + 1)}`, 409, 'exists');
  const relOld = fullOld.slice(cfg.dir.length + 1);
  const relNew = fullNew.slice(cfg.dir.length + 1);
  const commit = await commitEntries(cfg, message || `移动 ${relOld} → ${relNew}`, () => [
    { path: fullNew, mode: '100644', type: 'blob', sha: src.sha },
    { path: fullOld, mode: '100644', type: 'blob', sha: null },
  ]);
  return { commit: commit.sha, treeSha: treeOf(commit) };
}

/** 删除 */
export async function deleteBook(cfg, relPath, { message } = {}) {
  requireToken(cfg);
  const full = joinPath(cfg.dir, relPath);
  const src = await getFileSha(cfg, full);
  if (src && src.dir) throw new GhError('目标是目录，无法按文件删除', 422);
  const commit = await commitEntries(cfg, message || `删除 ${full.slice(cfg.dir.length + 1)}`, () => [
    { path: full, mode: '100644', type: 'blob', sha: null },
  ]);
  return { commit: commit.sha, treeSha: treeOf(commit) };
}

/** 删除仓库任意路径的文件（不存在则视为已删除） */
export async function deleteRepoFile(cfg, fullPath, { message } = {}) {
  requireToken(cfg);
  const cur = await readTextFileAt(cfg, fullPath, cfg.branch);
  if (!cur) return { unchanged: true };
  const commit = await commitEntries(cfg, message || `删除 ${fullPath}`, () => [
    { path: fullPath, mode: '100644', type: 'blob', sha: null },
  ]);
  return { commit: commit.sha, treeSha: treeOf(commit) };
}

/** 读取仓库任意路径的文本文件（返回 {text, sha}；不存在返回 null） */
export async function readTextFileAt(cfg, fullPath, ref) {
  const route = `${repoPath(cfg)}/contents/${fullPath.split('/').map(enc).join('/')}?ref=${enc(ref || cfg.branch)}&_=${Date.now()}`;
  let res;
  try {
    res = await api(cfg, route, { what: '读取文件', retries: 1 });
  } catch (e) {
    if (e instanceof GhError && e.status === 404) return null;
    throw e;
  }
  const j = await res.json();
  if (Array.isArray(j)) throw new GhError(`目标是目录：${fullPath}`, 422);
  if (!j || j.content == null) throw new GhError(`文件过大或无法读取：${fullPath}`, 0);
  const text = j.encoding === 'base64' ? new TextDecoder().decode(base64ToBytes(j.content)) : String(j.content);
  return { text, sha: j.sha || '' };
}

/**
 * 写入仓库任意路径的文本文件（覆盖）。
 * 传入 merge(remoteText) 时：每次尝试提交前按当前最新 head 重新读取远端并合并，
 * 返回 { text, changed }；changed=false 则放弃本次提交（返回 { unchanged: true }）。
 * 这样多人/多设备同时写同一文件时不会互相覆盖（配合 commitTree 的分支冲突重试）。
 */
export async function syncTextFile(cfg, fullPath, text, { message, merge } = {}) {
  requireToken(cfg);
  let finalText = text;
  try {
    const commit = await commitEntries(cfg, message || `更新 ${fullPath}`, async (parent) => {
      if (merge) {
        const remote = await readTextFileAt(cfg, fullPath, parent.sha);
        const res = merge(remote ? remote.text : null);
        if (!res || res.changed === false) {
          const err = new Error('unchanged');
          err.kind = 'unchanged';
          throw err;
        }
        finalText = res.text;
      }
      const bytes = new TextEncoder().encode(finalText);
      const blobRes = await api(cfg, `${repoPath(cfg)}/git/blobs`, { method: 'POST', body: { content: bytesToBase64(bytes), encoding: 'base64' }, what: '写入同步状态' });
      const blob = await blobRes.json();
      return [{ path: fullPath, mode: '100644', type: 'blob', sha: blob.sha }];
    });
    return { commit: commit.sha, treeSha: treeOf(commit), text: finalText };
  } catch (e) {
    if (e && e.kind === 'unchanged') return { unchanged: true, text: finalText };
    throw e;
  }
}

async function putBlob(cfg, text) {
  const bytes = new TextEncoder().encode(String(text));
  const blobRes = await api(cfg, `${repoPath(cfg)}/git/blobs`, { method: 'POST', body: { content: bytesToBase64(bytes), encoding: 'base64' }, what: '写入文件' });
  const blob = await blobRes.json();
  return blob.sha;
}

/** 创建仓库任意路径的新文本文件（路径唯一时用，例如一条分享消息） */
export async function createTextFile(cfg, fullPath, text, { message } = {}) {
  requireToken(cfg);
  const sha = await putBlob(cfg, text);
  const commit = await commitEntries(cfg, message || `创建 ${fullPath}`, () => [{ path: fullPath, mode: '100644', type: 'blob', sha }]);
  return { commit: commit.sha, treeSha: treeOf(commit), path: fullPath };
}

/** 移动仓库任意路径的文本文件（目标已存在则不覆盖） */
export async function moveRepoFile(cfg, oldPath, newPath, { message } = {}) {
  requireToken(cfg);
  if (oldPath === newPath) return { unchanged: true };
  const old = await readTextFileAt(cfg, oldPath, cfg.branch);
  if (!old) return { unchanged: true, missing: true };
  const dst = await readTextFileAt(cfg, newPath, cfg.branch);
  if (dst) return { unchanged: true, exists: true };
  const sha = await putBlob(cfg, old.text);
  const commit = await commitEntries(cfg, message || `移动 ${oldPath} → ${newPath}`, () => [
    { path: newPath, mode: '100644', type: 'blob', sha },
    { path: oldPath, mode: '100644', type: 'blob', sha: null },
  ]);
  return { commit: commit.sha, treeSha: treeOf(commit) };
}

// ---------- 用户注册表（.reader/_users.json） ----------
export const REGISTRY_PATH = '.reader/_users.json';

/** 读取用户注册表；远端文件不存在返回空表 */
export async function readRegistry(cfg) {
  const r = await readTextFileAt(cfg, REGISTRY_PATH, cfg.branch);
  const reg = parseUserRegistry(r ? r.text : '');
  if (reg === null) throw new GhError(`远端用户注册表不是合法 JSON：${REGISTRY_PATH}`, 422);
  return reg;
}

/**
 * 注册新用户名，或把旧用户名改名为新用户名（一个提交原子完成）：
 * - 查重（不区分大小写）：已被别人占用则抛 kind='taken'
 * - 改名时同时移动 books/_users/<旧>/* → books/_users/<新>/* 和 .reader/<旧>/state.json → .reader/<新>/state.json
 * 并发抢占：后提交者的分支更新失败后自动重试，在重试里重新读取注册表再查重。
 */
export async function claimUser(cfg, name, { oldName } = {}) {
  requireToken(cfg);
  const target = String(name || '').trim();
  if (!isValidUser(target)) throw new GhError('用户名格式不正确：2–24 个字符，可用中英文、数字、_ 和 -，不能以 _ 开头', 422, 'bad-name');
  const old = String(oldName || '').trim();
  const renaming = !!old && old !== target;
  let movedFiles = 0;
  let movedState = false;
  let skippedExisting = 0;
  let finalReg = null;
  const message = renaming ? `用户改名：${old} → ${target}` : `注册用户：${target}`;
  const commit = await commitEntries(cfg, message, async (parent) => {
    movedFiles = 0; movedState = false; skippedExisting = 0;
    const regText = await readTextFileAt(cfg, REGISTRY_PATH, parent.sha);
    const reg = parseUserRegistry(regText ? regText.text : '');
    if (reg === null) throw new GhError(`远端用户注册表不是合法 JSON：${REGISTRY_PATH}`, 422);
    if (registryHas(reg, target)) {
      const owner = Object.keys(reg.users).find((k) => sameUser(k, target));
      if (!renaming || !sameUser(owner, old)) throw new GhError(`用户名「${target}」已被占用，请换一个`, 409, 'taken');
    }
    let next = reg;
    let createdAt = Date.now();
    if (renaming) {
      for (const k of Object.keys(reg.users)) if (sameUser(k, old)) createdAt = reg.users[k].createdAt || createdAt;
      next = registryRemove(reg, old);
    }
    next = registryAdd(next, target, createdAt);
    finalReg = next;
    const entries = [{ path: REGISTRY_PATH, mode: '100644', type: 'blob', sha: await putBlob(cfg, JSON.stringify(next, null, 2) + '\n') }];
    if (renaming) {
      const oldPrefix = joinPath(cfg.dir, personalDir(old)) + '/';
      const newPrefix = joinPath(cfg.dir, personalDir(target)) + '/';
      const treeRes = await api(cfg, `${repoPath(cfg)}/git/trees/${enc(parent.tree.sha)}?recursive=1`, { what: '读取目录树' });
      const treeJson = await treeRes.json();
      const blobs = (treeJson.tree || []).filter((e) => e && e.type === 'blob' && e.path);
      const allPaths = new Set(blobs.map((e) => e.path));
      for (const e of blobs) {
        if (!e.path.startsWith(oldPrefix)) continue;
        const dst = newPrefix + e.path.slice(oldPrefix.length);
        if (allPaths.has(dst)) { skippedExisting++; continue; }
        entries.push({ path: dst, mode: '100644', type: 'blob', sha: e.sha });
        entries.push({ path: e.path, mode: '100644', type: 'blob', sha: null });
        movedFiles++;
      }
      const oldState = `.reader/${old}/state.json`;
      const newState = `.reader/${target}/state.json`;
      const oldText = await readTextFileAt(cfg, oldState, parent.sha);
      if (oldText) {
        if (allPaths.has(newState)) skippedExisting++;
        else {
          entries.push({ path: newState, mode: '100644', type: 'blob', sha: await putBlob(cfg, oldText.text) });
          entries.push({ path: oldState, mode: '100644', type: 'blob', sha: null });
          movedState = true;
        }
      }
    }
    return entries;
  });
  return { commit: commit.sha, treeSha: (commit.tree && commit.tree.sha) || '', registry: finalReg, movedFiles, movedState, skippedExisting };
}

// ---------- 提交历史（操作记录与撤销） ----------
/** 最近提交列表（可按路径过滤） */
export async function listCommits(cfg, { path = '', perPage = 30 } = {}) {
  const q = [`sha=${enc(cfg.branch)}`, `per_page=${perPage}`];
  if (path) q.push(`path=${enc(path)}`);
  const res = await api(cfg, `${repoPath(cfg)}/commits?${q.join('&')}`, { what: '读取操作记录', retries: 1 });
  const arr = await res.json();
  return (arr || []).map((c) => ({
    sha: c.sha,
    message: (c.commit && c.commit.message) || '',
    date: (c.commit && c.commit.author && c.commit.author.date) || '',
  }));
}

/** 单个提交详情（含改动的文件列表与父提交） */
export async function getCommit(cfg, sha) {
  const res = await api(cfg, `${repoPath(cfg)}/commits/${enc(sha)}`, { what: '读取提交', retries: 1 });
  const j = await res.json();
  return {
    sha: j.sha,
    message: (j.commit && j.commit.message) || '',
    authorName: (j.commit && j.commit.author && j.commit.author.name) || '',
    authorLogin: (j.author && j.author.login) || '',
    date: (j.commit && j.commit.author && j.commit.author.date) || '',
    parents: (j.parents || []).map((p) => ({ sha: p.sha })),
    files: (j.files || []).map((f) => ({ filename: f.filename, status: f.status, previous_filename: f.previous_filename || '' })),
  };
}

/** 按 tree sha 读取递归目录树 */
export async function getTreeBySha(cfg, treeSha) {
  const res = await api(cfg, `${repoPath(cfg)}/git/trees/${enc(treeSha)}?recursive=1`, { what: '读取目录树', retries: 1 });
  return res.json();
}

/** 读取某个提交对应的递归目录树 */
export async function getCommitTree(cfg, ref) {
  const res = await api(cfg, `${repoPath(cfg)}/git/commits/${enc(ref)}`, { what: '读取提交', retries: 1 });
  const j = await res.json();
  return getTreeBySha(cfg, j.tree.sha);
}

/** 读取仓库网页地址：不直连 github.com，统一走镜像（镜像不代理 /tree 子路径，给仓库根地址） */
export function repoWebUrl(cfg) {
  return mirrorGithub(`https://github.com/${cfg.owner}/${cfg.repo}`);
}
