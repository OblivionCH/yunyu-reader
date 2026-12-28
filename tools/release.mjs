/* 生成 GitHub 版本清单 releases/version.json 与 Release 说明（通用模块）
 * 用法：node tools/release.mjs [apk-path] [--notes "更新说明"] [--notes-file path]
 * APK 由 GitHub Actions / 本地上传到 GitHub Release，供 GitHub 镜像代理下载。
 * 约定：dist/release-notes.md 为 gh release create --notes-file 所用正文；releases/version.json 随 Release 资产与应用内更新读取。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const APP_NAME = '云屿读书';
const APP_SLUG = 'yunyu-reader';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const notesIdx = args.indexOf('--notes');
const notesFileIdx = args.indexOf('--notes-file');
const notesFlagValue = notesIdx >= 0 ? args[notesIdx + 1] : null;
const notesFileValue = notesFileIdx >= 0 ? args[notesFileIdx + 1] : null;
let notes = notesFlagValue || null;
if (!notes && notesFileValue && fs.existsSync(notesFileValue)) notes = fs.readFileSync(notesFileValue, 'utf8').trim();
const apkArg = args.find(a => !a.startsWith('--') && a !== notesFlagValue && a !== notesFileValue);

const candidates = apkArg ? [apkArg] : [
  path.join(root, 'dist', `${APP_SLUG}.apk`),
  path.join(root, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk')
];
const apk = candidates.find(p => fs.existsSync(p));
if (!apk) { console.error('未找到 APK，请先运行 tools/build-apk.sh 或指定路径'); process.exit(1); }

const gradle = fs.readFileSync(path.join(root, 'android/app/build.gradle'), 'utf8');
const version = (gradle.match(/versionName\s*=?\s*["']([^"']+)["']/) || [])[1];
const code = Number((gradle.match(/versionCode\s*=?\s*(\d+)/) || [])[1]);
if (!version || !Number.isFinite(code) || code <= 0) { console.error('无法读取 versionName / versionCode'); process.exit(1); }
const minSdk = Number((gradle.match(/minSdk(?:Version)?\s*=?\s*(\d+)/) || [])[1] || 0);
const minAndroid = minSdk
  ? (minSdk <= 21 ? 5 : minSdk <= 23 ? 6 : minSdk <= 25 ? 7 : minSdk <= 27 ? 8 : minSdk <= 28 ? 9 : minSdk <= 29 ? 10
    : minSdk <= 30 ? 11 : minSdk <= 31 ? 12 : minSdk <= 33 ? 13 : minSdk <= 34 ? 14 : minSdk <= 35 ? 15 : 16)
  : 8;

const cfgPath = path.join(root, 'web', 'updater.config.js');
if (fs.existsSync(cfgPath)) {
  const cfgVer = (fs.readFileSync(cfgPath, 'utf8').match(/appVersion:\s*'([^']+)'/) || [])[1];
  if (cfgVer && cfgVer !== version) {
    console.error(`版本不一致：build.gradle versionName=${version}，web/updater.config.js appVersion=${cfgVer}，请先同步再发版`);
    process.exit(1);
  }
}

if (!notes) {
  const noteFile = path.join(root, 'releases', 'notes', `${version}.md`);
  if (fs.existsSync(noteFile)) notes = fs.readFileSync(noteFile, 'utf8').trim();
  else console.warn(`⚠️ 未找到 releases/notes/${version}.md，清单将使用默认更新说明（应在打 tag 前提交该文件）`);
}

const buf = fs.readFileSync(apk);
const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
const manifest = {
  version,
  code,
  minSdk: minSdk || undefined,
  minAndroid,
  publishedAt: new Date().toISOString().slice(0, 10),
  notes: notes || `${APP_NAME} v${version} 发布`,
  apk: { name: `${APP_SLUG}-${version}.apk`, size: buf.length, sha256 }
};
if (!manifest.minSdk) delete manifest.minSdk;
const manifestPath = path.join(root, 'releases', 'version.json');
fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

const releaseNotes = [
  `## ${APP_NAME} v${version}`,
  '',
  manifest.notes,
  '',
  '| 项目 | 信息 |',
  '| --- | --- |',
  `| 安装包 | \`${manifest.apk.name}\` |`,
  `| 大小 | ${(buf.length / 1024 / 1024).toFixed(2)} MB |`,
  `| versionCode | ${code} |`,
  `| SHA-256 | \`${sha256}\` |`,
  '',
  '> 应用内「检查更新」通过内置 GitHub 镜像读取本发布中的 `version.json` 并下载安装包，下载后校验 SHA-256；镜像只换线路，不改变包内容与校验值。',
  ''
].join('\n');
fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
fs.writeFileSync(path.join(root, 'dist', 'release-notes.md'), releaseNotes, 'utf8');
console.log('已生成版本清单:', manifestPath);
console.log(JSON.stringify(manifest, null, 2));
