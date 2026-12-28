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
} from '../web/js/core.js';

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
