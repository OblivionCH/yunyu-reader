// 打包守卫：保证书库目录 books/ 与任何书籍文件都不会进入 web/（Capacitor webDir → APK）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB = path.join(ROOT, 'web');
const FORBIDDEN_EXT = new Set(['.epub', '.pdf', '.mobi', '.azw3', '.azw', '.fb2', '.cbz', '.cbr', '.djvu', '.docx', '.doc', '.rtf', '.kepub']);
const FORBIDDEN_DIRS = new Set(['books', 'shelf', '书库']);
const ALLOW_VENDOR_DIR = path.join(WEB, 'vendor');

const problems = [];
let fileCount = 0;

function walk(dir) {
  for (const name of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, name.name);
    const rel = path.relative(ROOT, full).replace(/\\/g, '/');
    if (name.isDirectory()) {
      if (FORBIDDEN_DIRS.has(name.name.toLowerCase())) problems.push(`禁止的目录进入 web/：${rel}`);
      walk(full);
      continue;
    }
    fileCount++;
    const ext = path.extname(name.name).toLowerCase();
    if (FORBIDDEN_EXT.has(ext)) problems.push(`书籍文件出现在 web/ 中：${rel}`);
    if (ext === '.txt' && !rel.startsWith('web/vendor/')) problems.push(`文本文件出现在 web/ 中（疑似书籍）：${rel}`);
  }
}

if (!fs.existsSync(WEB)) {
  console.error('web/ 目录不存在');
  process.exit(1);
}
walk(WEB);

// 书库目录必须存在且不在 web/ 下
const booksDir = path.join(ROOT, 'books');
if (!fs.existsSync(booksDir)) problems.push('书库目录 books/ 不存在（应位于仓库根目录、与 web/ 平级）');
if (path.resolve(WEB).startsWith(path.resolve(booksDir) + path.sep)) problems.push('web/ 不能位于 books/ 之下');

// 书库目录中允许的扩展名之外的内容提示（不阻止）
const allowedBookExt = new Set(['.md', '.txt', '.epub', '.pdf', '.html', '.htm', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.mobi', '.azw3', '.fb2', '.cbz', '.docx']);

if (problems.length) {
  console.error('✗ 打包守卫未通过：');
  for (const p of problems) console.error('  - ' + p);
  process.exit(1);
}
console.log(`✓ 打包守卫通过：web/ 共 ${fileCount} 个文件，未包含 books/ 或任何书籍文件；书库位于 books/（不会进入 APK）。`);
