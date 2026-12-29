# 云屿读书 · yunyu-reader

一个「书库在 GitHub、书本不在安装包里」的个人阅读器。当前版本 **v1.0.2**：Android APK 与 H5 预览共用同一份 `web/` 代码——五种阅读器、五套主题、桌面 / 手机版式、离线缓存、进度云同步、用户名与个人上传区、本机书同步与隐藏、发布查重、操作记录与撤销、分享消息；APK 内置默认 Token，并支持应用内自动更新（含下载进度百分比）。

- 方案文档：[云屿读书-需求与实现方案.md](./云屿读书-需求与实现方案.md)
- 更新日志：[CHANGELOG.md](./CHANGELOG.md)
- 书库目录：[`books/`](./books)（进仓库维护，**打包时不会进 APK**）
- 仓库：`OblivionCH/yunyu-reader`　包名：`club.yunyu.reader`
- APK 下载（GitHub Release，经镜像）：<https://gh-proxy.com/https://github.com/OblivionCH/yunyu-reader/releases/latest>
- 云屿软件中心（MCHub，局域网）：搜索「云屿读书」或访问 `http://127.0.0.1:8787/a/club.yunyu.reader`

## 本地运行（H5）

```bash
npm run serve     # 打开 http://127.0.0.1:5178
npm run check     # 打包守卫：web/ 里不允许出现 books/ 或书籍文件
npm test          # core 纯逻辑单测
npm run e2e       # 无头 Chrome 冒烟：手机视口全流程 + 桌面版式段（可选）
```

H5 预览不需要 `npm install`：`web/` 是纯静态站点，第三方库已放在 `web/vendor/`。构建 APK 才需要 `npm ci`、JDK 21 与 Android SDK 35。

## Android APK 与发布

- **安装**：安装 `yunyu-reader-<版本>.apk`；首次覆盖升级时系统会要求允许「安装未知应用」，开启即可。
- **应用内更新**：启动自动检查新版本（「设置 → 关于 → 应用更新」也可手动检查 / 下载并安装）。版本清单与 APK 只走 GitHub 镜像（`gh-proxy.com` → `ghproxy.net` → `cdn.gh-proxy.com`，失败自动切换并冷却），下载后校验 SHA-256，再调起系统安装覆盖升级；**不必重下安装包，也不必去软件中心**。「忽略此版本」按版本号记忆，新版本出现会再次提示。未授权安装时会跳到系统设置页，开启返回后自动续装。
- **两个渠道同一份包**：GitHub Release 与云屿软件中心（MCHub）发布的是同一个 CI 产物、同一 SHA-256；应用内更新只读 GitHub Release 的 `version.json` 与 APK（经镜像）。
- **发版**：`npm run bump -- X.Y.Z --notes "更新说明"` 同步 `android/app/build.gradle`（`versionCode` +1、`versionName`）、`package.json`、`web/updater.config.js`、`releases/notes/X.Y.Z.md`；提交后 `git tag vX.Y.Z && git push origin main --tags` 触发 `.github/workflows/release.yml` 签名构建、生成 `releases/version.json` 并发布 GitHub Release；随后用从镜像拉回的同一份 APK 执行 `npm run publish:mchub -- --apk dist/yunyu-reader-X.Y.Z.apk`，最后 `npm run verify:release -- --apk dist/yunyu-reader-X.Y.Z.apk --cert <证书SHA256>` 全绿才算发完。
- **签名证书**：一包一证、终身不变。当前证书 SHA-256：`B3:B9:B8:31:A6:FE:FE:75:90:36:64:A7:38:77:29:20:C3:58:7E:5E:BC:D5:5C:F0:32:F2:22:48:C6:89:53:E4`；keystore 与 `signing.env` 在 `.tools/`（已 `.gitignore`，绝不入库）；CI 使用仓库 Secrets `ANDROID_KEYSTORE_BASE64 / ANDROID_STORE_PASSWORD / ANDROID_KEY_ALIAS / ANDROID_KEY_PASSWORD`。
- **内置默认 Token**：本地由 `web/js/local-token.js`（已 `.gitignore`）提供；CI 构建前用仓库 Secret `BUILTIN_GH_TOKEN` 生成该文件（未配置则警告并构建不含默认 Token 的包，设置页手填 Token 即可）。
- **本机构建**：`bash tools/build-apk.sh`（在 Git Bash 中执行；Windows 下 `npm run apk` 经 cmd 调用可能找不到 Git Bash），产物 `dist/yunyu-reader.apk`；本地包只用于验证编译，**发版与上架必须使用 CI 产物**。
- **图标与启动图**：由 `web/img/icon.svg` 生成到 `android/app/src/main/res/`（自适应图标前景 + 背景 `#3D6E8F`、各密度 `ic_launcher` / `ic_launcher_round`、横竖屏启动图 `#f4f6f3` + 居中图标）。

## 第一次用

1. 打开后书架会自动读取 `books/` 目录（公开仓库无需 Token）。首次进入会让你取一个**用户名**（可点「稍后再说」，但上传 / 同步 / 分享前必须先设置）。
2. 要上传 / 改名 / 移动 / 删除 GitHub 上的书：到「设置」填一个 **Fine-grained PAT**（只授权本仓库，权限 `Contents: Read and write`），点「保存并测试连接」。
3. 点右下角「＋」：
   - **导入本机文件 / 文件夹**：存进浏览器本机书架（IndexedDB），保留子目录结构；
   - **上传到 GitHub 书库**：先选「我的上传区（默认）」或「公用书库」，再选目录；上传前会预检冲突并弹出汇总确认窗（同内容跳过 / 同名改名，不设覆盖）。
4. 测试素材在 `samples/`：UTF-8 小说、GBK 文本、Markdown、HTML、EPUB、PDF、PNG。

## 界面与设置（发布前打磨）

- **设置页 4 张卡**：书库连接 / 账号与同步 / 阅读与缓存 / 记录与数据（含关于）。仓库、分支、目录与 Token 收在「高级设置」里；原生壳内置默认 Token 时只显示书库摘要，并可展开「高级设置」测试连接。原来的「技术信息」收进默认折叠的折叠区。
- **原生壳行为**（APK / Capacitor 原生壳内生效，H5 预览不受影响）：系统返回键按「关弹层 → 退阅读器 → 设置页回书架 → 退出管理 → 退出应用」逐级处理；外链用系统浏览器打开；「添加」菜单不列「导入本机文件夹」，设置页不列「界面版式」；设置页「关于」内嵌应用更新面板（启动自动检查 / 手动检查 / 下载并安装）。
- **GitHub 链接与下载走镜像**：应用内的 GitHub 外链（关于里的仓库链接、设置页「在 GitHub 打开书库」）与书籍文件读取都先走 `gh-proxy.com` 镜像（再退 jsDelivr / 官方 API），不走直链；带 Token 的 `api.github.com` 读写仍直连官方，不经第三方镜像。Token 创建页需要 GitHub 登录态，只写路径不放外链。
- **操作记录**：摘要改成人话（上传 / 删除 / 发布 / 改名 / 移动《书名》），并按「今天 / 昨天 / 日期」分组，撤销按钮改为描边样式。
- **书架与阅读器细节**：没有个人上传时不显示「我的上传」；只有一个目录时不占目录行；统计只显示「共 N 本 · 显示 M 本」；toast 只留一条、弹层打开时移到顶部（弹层后开也会跟着移）；封面 12 色 × 3 变体；移动端字号与热区上调，阅读器滑杆更好拖，首次进入提示一次翻页手势；Markdown 表格按词换行。
- **阅读观感**：五套主题（纸白 / 羊皮 / 护眼绿 / 夜间 / 纯黑）的次级文字对比度均 ≥ 4.5:1；夜间与纯黑下 PDF 自动反色为暗底浅字（纯黑下页面暗底与页面背景融为一体）；桌面的阅读工具栏是居中的悬浮圆角条（对齐正文宽度）；阅读器内的提示浮在底部工具栏上方，不遮挡进度条。
- **读起来更顺**：目录当前章下方有一条细线显示本章已读进度（TXT / EPUB / Markdown / HTML / PDF 均有）；TXT 翻页与跨章滑入、EPUB 翻页淡入过渡，系统开启「减少动态效果」时自动关闭。

## 界面版式：手机版式 / 桌面版式 / 自动

同一份代码同时当手机 H5 和电脑网页用，不另开第二套版本：

- **自动**（默认）：窄屏（手机 / APK）走手机版式；窗口宽 ≥ 1024px 自动切桌面版式。
- **手机版式**：电脑上显示 430~480px 手机框，就是手机 H5 的样子，专门用来在电脑上测试手机版。
- **桌面版式**：左侧栏（导航 / 来源 / 目录 / 刷新 / 版式切换）+ 多列书架 + 更宽的阅读区（翻页时可选「双栏」），键盘 ← → / 空格 / PageUp / PageDown / Home / End 翻页，鼠标移到底部自动显示工具栏。

切换位置：「设置 → 界面版式」，或桌面侧栏底部「版式：…」。也可用网址参数临时指定：`?layout=phone` / `?layout=desktop` / `?layout=auto`（只在本次会话生效、不写入偏好，E2E 与截图用）。两种版式共用同一份本机书架、阅读进度与书签。

## 离线缓存与进度云同步

- **离线缓存**：打开 GitHub 书成功读取后自动把副本存进本机 IndexedDB，下次优先读本地、断网也能打开，书架标「离线」；「⋯」菜单可手动缓存 / 清除，设置页可关自动缓存、看占用、清空全部（单本自动缓存 ≤ 80 MB，总量约 400 MB 后淘汰最旧）。本机书本来就在本机，无需缓存。
- **进度云同步**：阅读进度与书签写入仓库隐藏目录 `.reader/<空间>/state.json`（不在书架显示、不进安装包）；有 Token 且开启同步时，翻页后防抖 3 秒自动推送，启动时自动拉取合并，也可在设置页点「保存并立即同步」。只同步 GitHub 书库里的书，本机书的进度只留本机。
- **阅读常亮**：进入阅读器时申请 Screen Wake Lock，退出释放（不支持的浏览器静默忽略）。

## 用户、个人上传区、发布与分享（v0.3）

- **用户名**：首次进入设置（之后在「设置 → 用户」修改）。2–24 个字符，中英文、数字、`_`、`-`，不能以 `_` 或 `.` 开头；在仓库注册表 `.reader/_users.json` 里查重（不区分大小写）。用户名同时是：**个人上传区目录** `books/_users/<用户名>/`、**同步空间** `.reader/<用户名>/state.json`、**分享消息署名**。改名是一个原子提交，会一起迁移个人上传区与同步进度；本机的进度 / 书签 / 离线缓存键也会跟着迁移。
- **个人上传区**：上传默认存进 `books/_users/<用户名>/`，只有自己在书架「我的上传」里看到（书封标「我」），别人看不到；也可以直接上传到公用书库。
- **查重与冲突**：上传 / 发布前按内容 sha（GitHub blob sha）预检并弹出汇总确认窗——同路径同内容自动跳过；公用书库任意位置已有相同内容默认跳过、可勾「仍要副本」；同名不同内容必须改名（预填 `名称 (2)`，可改可取消）；不设覆盖按钮。个人上传区只查同名，不按内容跨路径查重。
- **发布到公用书库**：个人上传区的书可在「⋯ → 发布到公用书库…」单本发布，或在管理模式下多选后点「发布」批量发布；选公用目录后同样走冲突确认窗，确认后把文件从个人区移动到公用目录，其他用户刷新即可看到。
- **操作记录与撤销**：桌面侧栏 / 设置页的「操作记录」列出最近只改 `books/` 的业务提交（上传 / 发布 / 重命名 / 移动 / 删除，自动过滤 `.reader/` 同步与消息提交）；点「撤销」会生成一个反向的新提交：恢复被删 / 被改的文件、移除新增的文件，提交后又被改过的路径会跳过并列出；撤销本身也可以再撤销。应用内只做普通提交，不做强推。
- **分享消息**：书的「⋯ → 分享给…」选择注册用户（可多选）或「所有人」，附一句 ≤ 200 字附言；消息写入 `.reader/_msg/<id>.json`。桌面侧栏 / 手机顶栏信封进入消息中心，未读有红点，点消息直接打开分享的书（书被移走时按 sha 兜底；别人的个人上传区里的书也能打开）。**能读这个仓库的人都能看到消息和这本书**；没有推送，刷新书架（60 秒轮询 / 切回窗口 / 手动刷新）时拉取；列表显示最近 60 天，已读只存本机。本机书分享前会先上传到自己的个人上传区。
- **同步本机书**：本机书卡片「⋯ → 同步到我的上传区」，或在管理模式下多选本机书点「同步」批量上传。同步成功后本机记录合并为 GitHub 个人上传区的书（进度、书签、离线缓存迁移，本机原文件移除，书架不留两份）；带本机目录结构。设置 → 账号与同步可开「导入后自动同步」（默认关闭，同内容跳过、同名不同内容自动改名）。单文件上限 95 MB，超过 50 MB 会提示大文件；GitHub 没有服务端分片合并接口，**不做分片上传**，超大书建议留本机。
- **本机隐藏**：GitHub 书的「⋯ → 从本机书架隐藏」只让这台设备不显示该书，不删 GitHub 内容、缓存和进度；设置 → 记录与数据可恢复。删除时明确区分：GitHub 书会同步删所有设备且可在操作记录撤销，本机书只删本机文件。
- **多人使用与信任模型**：所有人共用同一个分支、同一个 Token 权限模型（各自填自己的 Fine-grained Token），**没有管理员，互相信任**；所有操作都是普通提交，可撤销、可查历史，兜底是 Git 历史。建议仓库开启分支保护 / 禁止强推与删除，避免有人用 `git push --force` 抹掉历史；书库可设为只读公开、写权限只给需要的人。详见方案文档 §5.4–§5.6。

## 目录说明

| 路径 | 作用 | 进 APK？ |
| --- | --- | --- |
| `web/` | 前端（Capacitor 的 `webDir`） | ✅ |
| `android/` | Capacitor 7 Android 工程（`club.yunyu.reader`）与 `AppUpdatePlugin` | — |
| `releases/` | `version.json` 版本清单（CI 生成回写）与 `notes/<版本>.md` 发版说明 | ❌ |
| `books/` | 书库：书单与书本文件，按子目录分类；`_` 或 `.` 开头的文件不显示 | ❌ |
| `books/_users/<用户名>/` | 各人的个人上传区（只有本人在「我的上传」看到；发布后移到公用目录） | ❌ |
| `.reader/` | 运行时在仓库里生成的隐藏数据：`<用户名>/state.json` 进度书签、`_users.json` 用户注册表、`_msg/*.json` 分享消息 | ❌ |
| `samples/` | 本机导入用的测试样例 | ❌ |
| `.github/workflows/ci.yml` | push / PR 自动跑 `npm run check` 与 `npm test` | ❌ |
| `.github/workflows/release.yml` | 推 `v*` tag 自动签名构建、发 GitHub Release 并回写 `version.json` | ❌ |
| `tools/` | 本地服务、打包守卫、单测、E2E、APK 构建 / 版本升级 / 发版 / MCHub 上架 / 发版核验脚本 | ❌ |

## 支持格式（v1.0）

EPUB · PDF · TXT（UTF-8 / GBK 自动识别，自动分章）· Markdown · HTML · 图片（png/jpg/webp/gif）。
MOBI / AZW3 / FB2 / CBZ / DOCX 已识别并提示「待支持」，方案见文档 §6.1；下一步候选：DOCX / CBZ、全文搜索、PDF 文本层与页码跳转。

## 约定

- 命名：云屿系应用名「云屿XX」、包名 `club.yunyu.<slug>`、仓库 `OblivionCH/yunyu-<slug>`。
- 书本只存在 GitHub `books/` 或本机书架，`web/` 内任何书籍文件都会被 `npm run check` 拦下。
- 仓库运行时文件只放在 `.reader/`（同步状态、用户注册表、分享消息），不放进 `books/` 的公用区，也不会进入安装包。
- 多人共用书库：信任所有用户、没有管理员；应用内只做普通提交（不提供强推），建议在 GitHub 仓库设置里对 `main` 开启分支保护、禁止强推与删除。
- 发版沿用 `apk-release-update` 规范：一包一证、`versionCode` 单调递增、版本三处一致（`build.gradle` / `updater.config.js` / `releases/notes/<ver>.md`）、GitHub Release 与 MCHub 同一 CI 产物同一 SHA-256；应用内更新只走 GitHub 镜像，不走 `github.com` 直链。
- **APK 预置默认 Token**：`web/js/local-token.js` 已列入 `.gitignore`，**绝不提交到公开仓库**。它只在 Capacitor 原生壳（`isNativePlatform()`）里生效，作为内置默认 GitHub Token 免去首次填写；公开 H5、本机 `npm run serve` 预览与 E2E 都不会加载它。设置页可填自己的 Token 覆盖，留空即回退内置；CI 构建时由仓库 Secret `BUILTIN_GH_TOKEN` 注入。
  - 注意：APK 分发后 token 可被解包获得，只建议给「本来就让所有人写」的公开书库用；token 有效期（Fine-grained 常见 30/90 天）到期后需重新生成、替换本文件并重新打包。
  - 换电脑 / 重新 clone 仓库后需要重新创建该文件；若不需要内置，不创建（或删掉）即可。
