// 生成 samples/样例手册.pdf（开发期一次性脚本；不进构建、不进 APK）
// 用法：先 `npm i --no-save pdfkit`，再 `node tools/make-sample-pdf.mjs`
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const PDFDocument = require('pdfkit');
const fs = require('node:fs');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(ROOT, 'samples', '样例手册.pdf');
const doc = new PDFDocument({ size: 'A5', margin: 46, info: { Title: '云屿读书 · 样例手册', Author: 'Yunyu' } });
doc.pipe(fs.createWriteStream(out));

const sections = [
  ['Cover', ['YUNYU READER - SAMPLE PDF', 'A small manual for testing PDF rendering,', 'page navigation, zoom and outline.']],
  ['1. Getting Started', ['Open the shelf and pick this PDF.', 'The reader renders pages lazily while you scroll.', 'Use the bottom slider to jump to any page.', 'Pinch or use the zoom controls to fit the width.']],
  ['2. Managing the Shelf', ['Books can live in your GitHub books folder.', 'You may rename, move or delete them from the shelf.', 'Local files can be imported and keep their folders.']],
  ['3. Reading Comfort', ['Five themes are available: paper, sepia, green, night, black.', 'Font size and line height apply to EPUB, TXT, MD and HTML.', 'PDF zoom is independent from text settings.']],
  ['4. Tips', ['Tap the center of the screen to show or hide the toolbars.', 'Tap the left or right edge to turn pages.', 'Bookmarks remember your position in every book.']],
  ['5. Appendix', ['File formats: EPUB, PDF, TXT, Markdown, HTML, images.', 'Roadmap: highlights, notes, search, TTS, sync.', 'Repository: github.com/OblivionCH/yunyu-reader']],
];

for (let i = 0; i < sections.length; i++) {
  const [title, lines] = sections[i];
  if (i > 0) doc.addPage();
  doc.outline.addItem(title);
  doc.font('Helvetica-Bold').fontSize(i === 0 ? 22 : 17).fillColor('#2a4f6b').text(title, 46, i === 0 ? 210 : 70);
  doc.moveDown(1.2);
  doc.font('Helvetica').fontSize(12).fillColor('#333333');
  for (const line of lines) doc.text(line, { lineGap: 5 });
  if (i > 0) {
    doc.font('Helvetica').fontSize(9).fillColor('#888888').text(`Page ${i + 1} / ${sections.length}`, 46, 520, { align: 'center', width: 300 });
  }
}
doc.end();
console.log('pdf ->', out);
