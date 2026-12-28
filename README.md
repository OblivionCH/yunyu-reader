# 云屿读书 · yunyu-reader

一个「书库在 GitHub、书本不在安装包里」的个人阅读器。当前为 **v0.1.0 H5 预览版**，后续再落成 Android APK。

- 方案文档：[云屿读书-需求与实现方案.md](./云屿读书-需求与实现方案.md)
- 书库目录：[`books/`](./books)（进仓库维护，**打包时不会进 APK**）
- 目标仓库：`OblivionCH/yunyu-reader`　目标包名：`club.yunyu.reader`

## 本地运行（H5）

```bash
npm run serve     # 打开 http://127.0.0.1:5178
npm run check     # 打包守卫：web/ 里不允许出现 books/ 或书籍文件
npm test          # core 纯逻辑单测
npm run e2e       # 无头 Chrome 冒烟（可选）
```

不需要 `npm install`：`web/` 是纯静态站点，第三方库已放在 `web/vendor/`。

## 第一次用

1. 打开后书架会自动读取 `books/` 目录（公开仓库无需 Token）。
2. 要上传 / 改名 / 移动 / 删除 GitHub 上的书：到「设置」填一个 **Fine-grained PAT**（只授权本仓库，权限 `Contents: Read and write`），点「保存并测试连接」。
3. 点右下角「＋」：
   - **导入本机文件 / 文件夹**：存进浏览器本机书架（IndexedDB），保留子目录结构；
   - **上传到 GitHub 书库**：选目标目录后提交 commit，书架刷新即可看到。
4. 测试素材在 `samples/`：UTF-8 小说、GBK 文本、Markdown、HTML、EPUB、PDF、PNG。

## 目录说明

| 路径 | 作用 | 进 APK？ |
| --- | --- | --- |
| `web/` | 前端（Capacitor 的 `webDir`） | ✅ |
| `books/` | 书库：书单与书本文件，按子目录分类；`_` 或 `.` 开头的文件不显示 | ❌ |
| `samples/` | 本机导入用的测试样例 | ❌ |
| `tools/` | 本地服务、打包守卫、单测、端到端冒烟、样例生成 | ❌ |

## 支持格式（v0.1）

EPUB · PDF · TXT（UTF-8 / GBK 自动识别，自动分章）· Markdown · HTML · 图片（png/jpg/webp/gif）。
MOBI / AZW3 / FB2 / CBZ / DOCX 已识别并提示「待支持」，方案见文档 §6.1。

## 约定

- 命名：云屿系应用名「云屿XX」、包名 `club.yunyu.<slug>`、仓库 `OblivionCH/yunyu-<slug>`。
- 书本只存在 GitHub `books/` 或本机书架，`web/` 内任何书籍文件都会被 `npm run check` 拦下。
- APK 阶段沿用 `apk-release-update` 规范：一包一证、versionCode 单调递增、GitHub Release 与 MCHub 同一产物同一 SHA-256。
