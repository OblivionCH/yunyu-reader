// 云屿读书 · core 纯逻辑单测（node --test tools/test-core.mjs）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  detectFormat, extOf, bookTitle, dirname, basename, normalizeFolder, joinPath, sanitizeName, withSameExt,
  isIgnoredPath, parseTree, decodeText, isChapterTitle, buildSections, bytesToBase64, base64ToBytes,
  formatBytes, uniqueName, hashStr, coverPalette, SUPPORTED_ACCEPT,
  mergeSyncState, canonicalSyncState, emptySyncState, isValidSpace, normalizeSpace,
  isValidUser, normalizeUser, sameUser, personalDir, parseUserRegistry, registryHas, registryAdd, registryRemove,
  gitBlobSha, classifyDest, treeBlobMap, computeUndoEntries, msgVisibleTo, msgRecipients, filterMessages,
  MSG_NOTE_MAX, MSG_TTL_DAYS,
} from '../web/js/core.js';
import { GH_MIRROR, mirrorGithub } from '../web/js/util.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const readSample = (name) => new Uint8Array(fs.readFileSync(path.join(ROOT, 'samples', name)));

test('格式识别', () => {
  assert.equal(extOf('a.b.EPUB'), 'epub');
  assert.equal(detectFormat('三体.epub').format, 'epub');
  assert.equal(detectFormat('x.markdown').format, 'md');
  assert.equal(detectFormat('x.htm').format, 'html');
  assert.equal(detectFormat('p.jpg').format, 'image');
  assert.equal(detectFormat('p.webp').kind, 'image');
  const mobi = detectFormat('book.mobi');
  assert.equal(mobi.supported, false);
  assert.equal(mobi.kind, 'pending');
  assert.equal(detectFormat('archive.zip'), null);
  assert.equal(detectFormat('README'), null);
  assert.ok(SUPPORTED_ACCEPT.includes('.epub'));
});

test('书名与路径工具', () => {
  assert.equal(bookTitle('银河帝国_基地.epub'), '银河帝国 基地');
  assert.equal(dirname('a/b/c.txt'), 'a/b');
  assert.equal(dirname('c.txt'), '');
  assert.equal(basename('a/b/c.txt'), 'c.txt');
  assert.equal(normalizeFolder(' /小说// 科幻/./ '), '小说/科幻');
  assert.equal(joinPath('', 'a.txt'), 'a.txt');
  assert.equal(joinPath('小说', 'sub/a.txt'), '小说/sub/a.txt');
  assert.equal(sanitizeName('ok name.txt').ok, true);
  assert.equal(sanitizeName('bad/name.txt').ok, false);
  assert.equal(sanitizeName('a:b').ok, false);
  assert.equal(sanitizeName('   ').ok, false);
  assert.equal(withSameExt('新名字', '旧.epub'), '新名字.epub');
  assert.equal(withSameExt('新名字.epub', '旧.epub'), '新名字.epub');
  assert.equal(withSameExt('新名字.md', '旧.epub'), '新名字.md.epub');
});

test('忽略规则与 parseTree', () => {
  assert.equal(isIgnoredPath('_README.md'), true);
  assert.equal(isIgnoredPath('a/.hidden/x.pdf'), true);
  assert.equal(isIgnoredPath('README.md'), true);
  assert.equal(isIgnoredPath('示例/README.md'), false);
  const tree = {
    truncated: false,
    tree: [
      { path: 'web/index.html', type: 'blob', size: 10 },
      { path: 'books', type: 'tree' },
      { path: 'books/_README.md', type: 'blob', size: 100 },
      { path: 'books/README.md', type: 'blob', size: 100 },
      { path: 'books/示例/欢迎.txt', type: 'blob', size: 120, sha: 's1' },
      { path: 'books/小说/科幻/基地.epub', type: 'blob', size: 5000, sha: 's2' },
      { path: 'books/文档/手册.PDF', type: 'blob', size: 8000, sha: 's3' },
      { path: 'books/文档/旧书.mobi', type: 'blob', size: 3000, sha: 's4' },
      { path: 'books/文档/notes.zip', type: 'blob', size: 10 },
      { path: 'books/文档/notes.zip', type: 'tree' },
    ],
  };
  const items = parseTree(tree, 'books');
  assert.deepEqual(items.map((x) => x.path).sort(), ['文档/旧书.mobi', '文档/手册.PDF', '小说/科幻/基地.epub', '示例/欢迎.txt'].sort());
  assert.deepEqual(items.filter((x) => x.folder === '文档').map((x) => x.name).sort(), ['旧书.mobi', '手册.PDF'].sort(), '同目录的书应排在一起');
  const ep = items.find((x) => x.name === '基地.epub');
  assert.equal(ep.folder, '小说/科幻');
  assert.equal(ep.format, 'epub');
  assert.equal(ep.supported, true);
  assert.equal(items.find((x) => x.name === '旧书.mobi').supported, false);
  // 书库目录在根（空前缀）
  const root = parseTree({ tree: [{ path: 'a.txt', type: 'blob', size: 1 }] }, '');
  assert.equal(root.length, 1);
});

test('decodeText：UTF-8 / BOM / UTF-16 / GBK', () => {
  const enc = (s) => new TextEncoder().encode(s);
  assert.equal(decodeText(enc('你好，读书')).text, '你好，读书');
  const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...enc('带 BOM')]);
  const r = decodeText(bom);
  assert.equal(r.text, '带 BOM');
  assert.match(r.encoding, /UTF-8/);
  // GBK 样例
  const gbk = readSample('旧编码样例-GBK.txt');
  const d = decodeText(gbk);
  assert.match(d.encoding, /GB/);
  assert.ok(d.text.includes('旧编码样例'));
  assert.ok(d.text.includes('第一章 青石巷'));
  assert.ok(!d.text.includes('\ufffd'));
  // UTF-16LE
  const s = 'UTF16 文本测试';
  const u16 = new Uint8Array(2 + s.length * 2);
  u16[0] = 0xff; u16[1] = 0xfe;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); u16[2 + i * 2] = c & 255; u16[3 + i * 2] = c >> 8; }
  assert.equal(decodeText(u16).text, s);
});

test('分章：标题判断与样例小说', () => {
  assert.equal(isChapterTitle('第一章 潮水送来的木匣'), true);
  assert.equal(isChapterTitle('第12节'), true);
  assert.equal(isChapterTitle('序章 灯塔与旧书'), true);
  assert.equal(isChapterTitle('后记 合上的一页'), true);
  assert.equal(isChapterTitle('番外三'), true);
  assert.equal(isChapterTitle('第一章写的是他第一次出海时的情形，那天下着很大的雨。'), false);
  assert.equal(isChapterTitle('第一章的内容非常精彩。'), false);
  assert.equal(isChapterTitle('Chapter 3 The Sea'), true);

  const bytes = readSample('示例小说-星海拾遗.txt');
  const { text, encoding } = decodeText(bytes);
  assert.match(encoding, /UTF-8/);
  const secs = buildSections(text);
  const titles = secs.map((s) => s.title);
  assert.ok(titles.includes('序章 灯塔与旧书'), '应识别序章');
  assert.ok(titles.includes('第一章 潮水送来的木匣'));
  assert.ok(titles.includes('第五章 慢下来的时间'));
  assert.ok(titles.includes('后记 合上的一页'));
  assert.equal(titles.filter((t) => t.startsWith('第') && t.includes('章')).length, 5);
  // 第一个分节是书名 / 简介（开篇）
  assert.equal(secs[0].title, '开篇');
  // 每节都不超长
  for (const s of secs) assert.ok(s.text.length <= 6000, `${s.title} 过长：${s.text.length}`);
});

test('分章：无标题长文本按段落切分；空文本', () => {
  const longPara = '　　' + '天地玄黄宇宙洪荒。'.repeat(120); // ~1080 字
  const text = Array.from({ length: 16 }, () => longPara).join('\n');
  const secs = buildSections(text);
  assert.ok(secs.length >= 3, '应切成多节');
  assert.equal(secs[0].title, '开篇');
  assert.ok(secs[1].title.startsWith('开篇 · 2'));
  for (const s of secs) assert.ok(s.text.length <= 6000);
  assert.deepEqual(buildSections('').map((s) => s.title), ['全文']);
  assert.equal(buildSections('只有一段话。')[0].text, '只有一段话。');
});

test('GBK 文本分章', () => {
  const secs = buildSections(decodeText(readSample('旧编码样例-GBK.txt')).text);
  const titles = secs.map((s) => s.title);
  assert.ok(titles.includes('第一章 青石巷'));
  assert.ok(titles.includes('第三章 归途'));
});

test('base64 往返与工具函数', () => {
  const bytes = new Uint8Array(200000);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 37) & 255;
  const b64 = bytesToBase64(bytes);
  const back = base64ToBytes(b64);
  assert.equal(back.length, bytes.length);
  assert.equal(back[12345], bytes[12345]);
  assert.equal(bytesToBase64(new TextEncoder().encode('云屿读书')), '5LqR5bG/6K+75Lmm');

  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1024), '1.0 KB');
  assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB');
  const set = new Set(['a.epub', 'a (2).epub']);
  assert.equal(uniqueName('a.epub', set), 'a (3).epub');
  assert.equal(uniqueName('b.epub', set), 'b.epub');
  assert.equal(typeof hashStr('abc'), 'number');
  assert.deepEqual(coverPalette('三体'), coverPalette('三体'));
});

test('云同步：空间名校验与默认值', () => {
  assert.equal(isValidSpace('default'), true);
  assert.equal(isValidSpace('小明'), true);
  assert.equal(isValidSpace('me-2_ok'), true);
  assert.equal(isValidSpace(''), false);
  assert.equal(isValidSpace('a/b'), false);
  assert.equal(isValidSpace('..'), false);
  assert.equal(isValidSpace('a'.repeat(25)), false);
  assert.equal(normalizeSpace(' 小明 '), '小明');
  assert.equal(normalizeSpace('bad/name'), 'default');
  assert.equal(normalizeSpace(''), 'default');
});

test('云同步：LWW 合并、墓碑与过期清理', () => {
  const now = 1000;
  const local = {
    version: 1, updatedAt: 0,
    progress: {
      'gh:a.txt': { percent: 0.2, label: 'A', updatedAt: 100 },
      'gh:b.txt': { percent: 0.5, label: 'B', updatedAt: 300 },
      'gh:del.txt': { deleted: true, updatedAt: 250 },
    },
    marks: {
      m1: { id: 'm1', bookKey: 'gh:a.txt', label: '书签1', createdAt: 50, updatedAt: 100 },
      m2: { id: 'm2', bookKey: 'gh:b.txt', label: '旧书签', createdAt: 60, updatedAt: 100 },
    },
  };
  const remote = {
    version: 1, updatedAt: 0,
    progress: {
      'gh:a.txt': { percent: 0.8, label: 'A-remote', updatedAt: 200 }, // 远端更新 → 胜出
      'gh:b.txt': { percent: 0.1, label: 'B-old', updatedAt: 150 },    // 本机更新 → 保留本机
      'gh:del.txt': { percent: 0.9, label: 'resurrect', updatedAt: 200 }, // 本机墓碑更新 → 删除胜出
      'gh:new.txt': { percent: 0.4, label: 'N', updatedAt: 120 },      // 只在远端 → 并入
    },
    marks: {
      m1: { id: 'm1', bookKey: 'gh:a.txt', label: '书签1-remote', createdAt: 50, updatedAt: 400 }, // 远端更新
      m2: { id: 'm2', bookKey: 'gh:b.txt', label: '旧书签', createdAt: 60, updatedAt: 100, deleted: true }, // 同时间：本机优先
      m3: { id: 'm3', bookKey: 'gh:b.txt', label: '远端新增', createdAt: 500, updatedAt: 500 },
    },
  };
  const merged = mergeSyncState(local, remote, { now, tombTtl: 1000 });
  assert.equal(merged.progress['gh:a.txt'].percent, 0.8);
  assert.equal(merged.progress['gh:b.txt'].percent, 0.5);
  assert.equal(merged.progress['gh:del.txt'].deleted, true);
  assert.equal(merged.progress['gh:new.txt'].percent, 0.4);
  assert.equal(merged.marks.m1.label, '书签1-remote');
  assert.equal(merged.marks.m2.deleted, undefined, '同时间保留本机（未删除）');
  assert.equal(merged.marks.m3.label, '远端新增');
  assert.equal(merged.version, 1);

  // 墓碑过期（60 天后）被清理
  const later = mergeSyncState(local, remote, { now: now + 1001, tombTtl: 1000 });
  assert.equal(later.progress['gh:del.txt'], undefined);

  // 幂等：再次合并结果不变
  const again = mergeSyncState(merged, remote, { now, tombTtl: 1000 });
  assert.equal(canonicalSyncState(again), canonicalSyncState(merged));
  // 规范化比较忽略顶层 updatedAt 与键顺序
  const a = { version: 1, updatedAt: 1, progress: { x: { updatedAt: 2, percent: 0.1 }, y: { percent: 0.2, updatedAt: 3 } }, marks: {} };
  const b = { version: 1, updatedAt: 999, progress: { y: { updatedAt: 3, percent: 0.2 }, x: { percent: 0.1, updatedAt: 2 } }, marks: {} };
  assert.equal(canonicalSyncState(a), canonicalSyncState(b));
  assert.equal(emptySyncState().progress && Object.keys(emptySyncState().progress).length, 0);
});


// ---------- v0.3：用户 / 个人上传区 / 查重 / 撤销 / 消息 ----------
test('用户名校验、大小写与个人上传区目录', () => {
  assert.equal(isValidUser('ab'), true);
  assert.equal(isValidUser('小明'), true);
  assert.equal(isValidUser('a-b_c9'), true);
  assert.equal(isValidUser('a'), false);
  assert.equal(isValidUser('_ab'), false);
  assert.equal(isValidUser('.ab'), false);
  assert.equal(isValidUser('a b'), false);
  assert.equal(isValidUser('a/b'), false);
  assert.equal(isValidUser('a'.repeat(24)), true);
  assert.equal(isValidUser('a'.repeat(25)), false);
  assert.equal(normalizeUser('  小明  '), '小明');
  assert.equal(normalizeUser('_bad'), '');
  assert.equal(sameUser('Alice', 'alice'), true);
  assert.equal(sameUser('小明', '小明'), true);
  assert.equal(sameUser('a', 'b'), false);
  assert.equal(personalDir('alice'), '_users/alice');
  assert.equal(personalDir('alice', '小说/科幻'), '_users/alice/小说/科幻');
  assert.equal(personalDir('alice', '  /  '), '_users/alice');
});

test('用户注册表：解析、查重、增删（不区分大小写）', () => {
  const empty = parseUserRegistry('');
  assert.deepEqual(empty, { version: 1, users: {} });
  assert.equal(parseUserRegistry('not json'), null);
  assert.equal(parseUserRegistry('[1,2]'), null);
  const reg = parseUserRegistry(JSON.stringify({ version: 1, users: { alice: { createdAt: 10, updatedAt: 10 }, '_bad': { createdAt: 1 }, '小明': { createdAt: 20 } } }));
  assert.deepEqual(Object.keys(reg.users).sort(), ['alice', '小明'].sort());
  assert.equal(registryHas(reg, 'ALICE'), true);
  assert.equal(registryHas(reg, 'bob'), false);
  const added = registryAdd(reg, 'Alice', 99);
  assert.deepEqual(Object.keys(added.users), ['小明', 'Alice'], '同名（不同大小写）替换为新写法');
  assert.equal(added.users.Alice.createdAt, 99);
  const added2 = registryAdd(reg, 'bob', 50);
  assert.equal(registryHas(added2, 'BOB'), true);
  assert.equal(registryHas(added2, 'alice'), true);
  const removed = registryRemove(added2, 'ALICE');
  assert.equal(registryHas(removed, 'alice'), false);
  assert.equal(registryHas(removed, 'bob'), true);
  assert.equal(registryHas(reg, 'alice'), true, '原对象不被修改');
});

test('parseTree：只保留自己的个人上传区', () => {
  const tree = {
    tree: [
      { path: 'books/公用/c.txt', type: 'blob', size: 10, sha: 'sc' },
      { path: 'books/公用/子/d.txt', type: 'blob', size: 10, sha: 'sd' },
      { path: 'books/_users/alice/小说/a.txt', type: 'blob', size: 20, sha: 'sa' },
      { path: 'books/_users/alice/根.md', type: 'blob', size: 20, sha: 'sm' },
      { path: 'books/_users/alice/.hidden/x.txt', type: 'blob', size: 20, sha: 'sh' },
      { path: 'books/_users/bob/b.txt', type: 'blob', size: 30, sha: 'sb' },
      { path: 'books/_users/README.md', type: 'blob', size: 30, sha: 'sr' },
      { path: 'books/_README.md', type: 'blob', size: 30, sha: 'sx' },
    ],
  };
  const pub = parseTree(tree, 'books');
  assert.deepEqual(pub.map((x) => x.path).sort(), ['公用/c.txt', '公用/子/d.txt'].sort());
  assert.equal(pub.every((x) => x.personal === false), true);

  const mine = parseTree(tree, 'books', { user: 'alice' });
  assert.deepEqual(mine.map((x) => x.path).sort(), ['_users/alice/小说/a.txt', '_users/alice/根.md', '公用/c.txt', '公用/子/d.txt'].sort());
  const a = mine.find((x) => x.name === 'a.txt');
  assert.equal(a.personal, true);
  assert.equal(a.folder, '小说');
  assert.equal(a.dir, '_users/alice/小说');
  assert.equal(a.path, '_users/alice/小说/a.txt');
  const m = mine.find((x) => x.name === '根.md');
  assert.equal(m.folder, '');
  assert.equal(m.dir, '_users/alice');
  assert.equal(m.personal, true);
  assert.equal(mine.some((x) => x.name === 'b.txt'), false, '别人的个人区不可见');
  // 没设用户名时不显示任何个人区
  assert.equal(parseTree(tree, 'books', { user: '' }).some((x) => x.personal), false);
});

test('gitBlobSha 与 GitHub blob sha 一致', async () => {
  const enc = new TextEncoder();
  assert.equal(await gitBlobSha(enc.encode('hello\n')), 'ce013625030ba8dba906f756967f9e9ca394464a');
  assert.equal(await gitBlobSha(new Uint8Array(0)), 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391');
});

test('classifyDest：公用查重与个人区只查同名', () => {
  const existing = [
    { name: 'a.txt', folder: '', sha: 's1', path: 'a.txt' },
    { name: 'b.txt', folder: 'pub', sha: 's2', path: 'pub/b.txt' },
  ];
  const pub = classifyDest([
    { name: 'a.txt', sha: 's1' },
    { name: 'a.txt', sha: 'sX' },
    { name: 'c.txt', sha: 's2' },
    { name: 'd.txt', sha: 's3' },
    { name: 'b.txt', sha: 's2' },
  ], existing, '', 'public');
  assert.equal(pub[0].status, 'exists');
  assert.equal(pub[0].same.path, 'a.txt');
  assert.equal(pub[1].status, 'rename');
  assert.equal(pub[1].conflictName, 'a.txt');
  assert.equal(pub[2].status, 'dup');
  assert.equal(pub[2].same.path, 'pub/b.txt');
  assert.equal(pub[2].conflictName, '');
  assert.equal(pub[3].status, 'new');
  assert.equal(pub[4].status, 'dup', '公用库任意位置有相同内容都算重复');

  const pub2 = classifyDest([{ name: 'b.txt', sha: 's2' }, { name: 'b.txt', sha: 's9' }], existing, 'pub', 'public');
  assert.equal(pub2[0].status, 'exists');
  assert.equal(pub2[1].status, 'rename');

  const mine = classifyDest([
    { name: 'a.txt', sha: 's1' },
    { name: 'a.txt', sha: 's2' },
    { name: 'z.txt', sha: 's2' },
  ], existing, '', 'personal');
  assert.equal(mine[0].status, 'exists');
  assert.equal(mine[1].status, 'rename', '个人区同名不同内容要改名');
  assert.equal(mine[2].status, 'new', '个人区不按内容跨路径查重');
});

test('computeUndoEntries：反向变更、跳过后续修改、忽略已撤销', () => {
  const T = (obj) => ({ tree: Object.entries(obj).map(([p, sha]) => ({ path: p, type: 'blob', sha })) });
  const parent = T({ 'books/a.txt': 'sA', 'books/old.txt': 'sO', '.reader/x/state.json': 'r1' });
  const commit = T({ 'books/a.txt': 'sA2', 'books/new.txt': 'sN', '.reader/x/state.json': 'r2' });
  const head = commit;

  const r1 = computeUndoEntries(parent, commit, head, 'books');
  const map1 = Object.fromEntries(r1.entries.map((e) => [e.path, e.sha]));
  assert.deepEqual(map1, { 'books/a.txt': 'sA', 'books/new.txt': null, 'books/old.txt': 'sO' });
  assert.equal(r1.skipped.length, 0, '书库目录之外的 .reader 变更不参与撤销');
  assert.equal(treeBlobMap(parent, 'books').get('books/a.txt'), 'sA');

  // 后续有人又改了 a.txt → 跳过 a.txt
  const head2 = T({ 'books/a.txt': 'sA3', 'books/new.txt': 'sN' });
  const r2 = computeUndoEntries(parent, commit, head2, 'books');
  const map2 = Object.fromEntries(r2.entries.map((e) => [e.path, e.sha]));
  assert.deepEqual(map2, { 'books/new.txt': null, 'books/old.txt': 'sO' });
  assert.deepEqual(r2.skipped.map((s) => s.path), ['books/a.txt']);
  // 被删的路径后来又被别人以不同内容重建 → 同样跳过
  const head2b = T({ 'books/a.txt': 'sA2', 'books/new.txt': 'sN', 'books/old.txt': 'sO2' });
  const r2b = computeUndoEntries(parent, commit, head2b, 'books');
  assert.deepEqual(Object.fromEntries(r2b.entries.map((e) => [e.path, e.sha])), { 'books/a.txt': 'sA', 'books/new.txt': null });
  assert.deepEqual(r2b.skipped.map((s) => s.path), ['books/old.txt']);

  // 已经撤销过（回到 parent 状态）→ 无可撤销
  const head3 = parent;
  const r3 = computeUndoEntries(parent, commit, head3, 'books');
  assert.equal(r3.entries.length, 0);
  assert.equal(r3.skipped.length, 0);

  // 撤销提交本身可再撤销：parent=commit, commit=undo, head=undo → 恢复 commit 状态
  const undoTree = T({ 'books/a.txt': 'sA', 'books/old.txt': 'sO', '.reader/x/state.json': 'r2' });
  const r4 = computeUndoEntries(commit, undoTree, undoTree, 'books');
  const map4 = Object.fromEntries(r4.entries.map((e) => [e.path, e.sha]));
  assert.deepEqual(map4, { 'books/a.txt': 'sA2', 'books/new.txt': 'sN', 'books/old.txt': null });
});

test('分享消息：可见性、收件人与 60 天有效期', () => {
  const now = 1_700_000_000_000;
  const day = 24 * 3600 * 1000;
  const mk = (id, to, daysAgo) => ({ id, from: 'alice', to, type: 'share', note: '', createdAt: now - daysAgo * day, book: { path: 'a.txt', title: 'A' } });
  const all = [
    mk('m1', '*', 1),
    mk('m2', 'bob', 2),
    mk('m3', ['bob', 'Carol'], 3),
    mk('m4', 'dave', 4),
    mk('m5', 'bob', 61),
  ];
  assert.equal(msgVisibleTo(all[0], 'anyone'), true);
  assert.equal(msgVisibleTo(all[1], 'BOB'), true);
  assert.equal(msgVisibleTo(all[1], 'alice'), false);
  assert.equal(msgVisibleTo(all[2], 'carol'), true);
  assert.deepEqual(msgRecipients(all[0]), ['所有人']);
  assert.deepEqual(msgRecipients(all[2]), ['bob', 'Carol']);
  assert.deepEqual(filterMessages(all, 'bob', now).map((m) => m.id), ['m1', 'm2', 'm3']);
  assert.deepEqual(filterMessages(all, 'alice', now).map((m) => m.id), ['m1'], '自己的定向分享不会出现在自己收件箱');
  assert.equal(filterMessages(all, 'bob', now + 60 * day).some((m) => m.id === 'm1'), false, '超过 60 天不再显示');
  assert.equal(MSG_TTL_DAYS, 60);
  assert.equal(MSG_NOTE_MAX, 200);
});

test('GitHub 链接统一走镜像，不走直链', () => {
  assert.equal(GH_MIRROR, 'https://gh-proxy.com/');
  assert.equal(mirrorGithub('https://github.com/OblivionCH/yunyu-reader'), 'https://gh-proxy.com/https://github.com/OblivionCH/yunyu-reader');
  assert.equal(mirrorGithub('https://raw.githubusercontent.com/a/b/main/x.txt'), 'https://gh-proxy.com/https://raw.githubusercontent.com/a/b/main/x.txt');
  assert.equal(mirrorGithub('https://gh-proxy.com/https://github.com/a/b'), 'https://gh-proxy.com/https://github.com/a/b', '已镜像不重复拼接');
  assert.equal(mirrorGithub('https://api.github.com/repos/a/b'), 'https://api.github.com/repos/a/b', '带 Token 的 API 不经过第三方镜像');
  assert.equal(mirrorGithub('https://example.com/a'), 'https://example.com/a');
  assert.equal(mirrorGithub(''), '');
  assert.equal(mirrorGithub(null), '');
});

test('应用内更新：原生下载进度上报不再中 getLong 的招', () => {
  const java = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/club/yunyu/reader/AppUpdatePlugin.java'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  assert.equal(/call\.getLong\(\s*"size"/.test(java), false, 'Capacitor 的 getLong 只认 Long，JS 整数是 Integer，会落回 0 导致进度恒为 0%');
  assert.match(java, /instanceof Number/, 'size 必须按 Number 读取');
  assert.match(java, /runOnUi\(\(\) -> notifyListeners\("downloadProgress"/, '进度事件在 UI 线程通知');
  assert.match(java, /getContentLengthLong\(\)/, '清单缺 size 时用 Content-Length 兜底进度');
  const js = fs.readFileSync(path.join(ROOT, 'web/js/updater.js'), 'utf8');
  assert.match(js, /addListener\('downloadProgress'/, '前端监听 downloadProgress');
  assert.match(js, /Math\.max\(0, Math\.min\(99, Math\.round\(d\.percent\)\)\)/, '进度百分比裁剪到 0~99');
});
