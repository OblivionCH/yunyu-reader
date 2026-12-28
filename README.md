# 云屿读书 · yunyu-reader

一个「书库在 GitHub、书本不在安装包里」的个人阅读器。当前为 **v0.2.0 H5 预览版**（含桌面版式、离线缓存、进度云同步），后续再落成 Android APK。

- 方案文档：[云屿读书-需求与实现方案.md](./云屿读书-需求与实现方案.md)
- 更新日志：[CHANGELOG.md](./CHANGELOG.md)
- 书库目录：[`books/`](./books)（进仓库维护，**打包时不会进 APK**）
- 目标仓库：`OblivionCH/yunyu-reader`　目标包名：`club.yunyu.reader`

## 本地运行（H5）

```bash
npm run serve     # 打开 http://127.0.0.1:5178
npm run check     # 打包守卫：web/ 里不允许出现 books/ 或书籍文件
npm test          # core 纯逻辑单测
npm run e2e       # 无头 Chrome 冒烟：手机视口全流程 + 桌面版式段（可选）
```

不需要 `npm install`：`web/` 是纯静态站点，第三方库已放在 `web/vendor/`。

## 第一次用

1. 打开后书架会自动读取 `books/` 目录（公开仓库无需 Token）。
2. 要上传 / 改名 / 移动 / 删除 GitHub 上的书：到「设置」填一个 **Fine-grained PAT**（只授权本仓库，权限 `Contents: Read and write`），点「保存并测试连接」。
3. 点右下角「＋」：
   - **导入本机文件 / 文件夹**：存进浏览器本机书架（IndexedDB），保留子目录结构；
   - **上传到 GitHub 书库**：选目标目录后提交 commit，书架刷新即可看到。
4. 测试素材在 `samples/`：UTF-8 小说、GBK 文本、Markdown、HTML、EPUB、PDF、PNG。

## 界面版式：手机版式 / 桌面版式 / 自动

同一份代码同时当手机 H5 和电脑网页用，不另开第二套版本：

- **自动**（默认）：窄屏（手机 / 未来的 APK）走手机版式；窗口宽 ≥ 1024px 自动切桌面版式。
- **手机版式**：电脑上显示 430~480px 手机框，就是手机 H5 的样子，专门用来在电脑上测试手机版。
- **桌面版式**：左侧栏（导航 / 来源 / 目录 / 刷新 / 版式切换）+ 多列书架 + 更宽的阅读区（翻页时可选「双栏」），键盘 ← → / 空格 / PageUp / PageDown / Home / End 翻页，鼠标移到底部自动显示工具栏。

切换位置：「设置 → 界面版式」，或桌面侧栏底部「版式：…」。也可用网址参数临时指定：`?layout=phone` / `?layout=desktop` / `?layout=auto`（只在本次会话生效、不写入偏好，E2E 与截图用）。两种版式共用同一份本机书架、阅读进度与书签。

## 离线缓存与进度云同步

- **离线缓存**：打开 GitHub 书成功读取后自动把副本存进本机 IndexedDB，下次优先读本地、断网也能打开，书架标「离线」；「⋯」菜单可手动缓存 / 清除，设置页可关自动缓存、看占用、清空全部（单本自动缓存 ≤ 80 MB，总量约 400 MB 后淘汰最旧）。本机书本来就在本机，无需缓存。
- **进度云同步**：阅读进度与书签写入仓库隐藏目录 `.reader/<空间>/state.json`（不在书架显示、不进安装包）；有 Token 且开启同步时，翻页后防抖 3 秒自动推送，启动时自动拉取合并，也可在设置页点「保存并立即同步」。只同步 GitHub 书库里的书，本机书的进度只留本机。
- **多人使用**：同一设备多人用 → 各用各的浏览器档案 / 或后续版本的本机多档案；共用同一个 GitHub 书库 → 每人填**不同的同步空间名**（如 `me`、`xiaoming`），进度各存各的文件互不覆盖，书库可设为只读共享、写权限只给管理员；各自独立书库 → 各自填自己的仓库与 Token 即可。详见方案文档 §5.3。
- **阅读常亮**：进入阅读器时申请 Screen Wake Lock，退出释放（不支持的浏览器静默忽略）。

## 目录说明

| 路径 | 作用 | 进 APK？ |
| --- | --- | --- |
| `web/` | 前端（Capacitor 的 `webDir`） | ✅ |
| `books/` | 书库：书单与书本文件，按子目录分类；`_` 或 `.` 开头的文件不显示 | ❌ |
| `.reader/` | 运行时由云同步在仓库里生成的进度/书签文件（按空间分目录），不在本地模板中 | ❌ |
| `samples/` | 本机导入用的测试样例 | ❌ |
| `tools/` | 本地服务、打包守卫、单测、端到端冒烟、样例生成 | ❌ |
| `.github/workflows/ci.yml` | push / PR 自动跑 `npm run check` 与 `npm test` | ❌ |

## 支持格式（v0.2）

EPUB · PDF · TXT（UTF-8 / GBK 自动识别，自动分章）· Markdown · HTML · 图片（png/jpg/webp/gif）。
MOBI / AZW3 / FB2 / CBZ / DOCX 已识别并提示「待支持」，方案见文档 §6.1；下一步候选：DOCX / CBZ、全文搜索、PDF 文本层与页码跳转。

## 约定

- 命名：云屿系应用名「云屿XX」、包名 `club.yunyu.<slug>`、仓库 `OblivionCH/yunyu-<slug>`。
- 书本只存在 GitHub `books/` 或本机书架，`web/` 内任何书籍文件都会被 `npm run check` 拦下。
- 仓库运行时文件只放在 `.reader/`（云同步状态），不放进 `books/`，也不会进入安装包。
- APK 阶段沿用 `apk-release-update` 规范：一包一证、versionCode 单调递增、GitHub Release 与 MCHub 同一产物同一 SHA-256。
