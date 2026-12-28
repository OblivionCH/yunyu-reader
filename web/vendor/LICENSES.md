# 第三方库（均已本地化到 web/vendor/，运行时无需外网 CDN）

| 文件 | 项目 | 版本 | 许可证 |
| --- | --- | --- | --- |
| epub.min.js | epub.js (futurepress) | 0.3.93 | Free BSD |
| jszip.min.js | JSZip | 3.10.2 | MIT or GPLv3 |
| pdf.min.js / pdf.worker.min.js | pdf.js (Mozilla) | 3.11.174 (legacy) | Apache-2.0 |
| marked.min.js | marked | 12.0.2 | MIT |
| purify.min.js | DOMPurify | 3.5.2 | Apache-2.0 / MPL-2.0 |

升级方式：在临时目录 `npm i epubjs@x pdfjs-dist@x marked@x dompurify@x jszip` 后，把对应 dist 文件复制到本目录，并更新上表版本号。
