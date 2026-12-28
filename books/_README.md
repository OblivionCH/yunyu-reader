# 云屿读书 · 书库目录（books/）

这个目录就是「云屿读书」的书库，**只存在于 GitHub 仓库里，不会被打包进安装包**（打包只取 `web/`）。

- 文件放在哪个子目录，书就归在哪个「目录」下；可以任意嵌套，例如 `小说/科幻/三体.epub`。
- 以 `_` 或 `.` 开头的文件和目录、以及根目录的 `README.md` 不会显示在书架（用来放说明）。
- 在 App 里「上传到 GitHub 书库」会直接向本目录提交 commit；在 GitHub 网页或本地 `git push` 进来的文件也会立刻出现在书架。
- 支持：`.epub .pdf .txt .md .markdown .html .htm .png .jpg .jpeg .webp .gif`；`.mobi .azw3 .fb2 .cbz .docx` 等会被识别但暂不能打开。
- 建议单本不超过 50 MB（GitHub 接口单文件上限约 100 MB），整个仓库控制在 1 GB 以内。
- 公开仓库里的文件任何人可见，请勿放隐私或侵权资料；需要保密时把仓库改为私有并在 App 设置里填好 Token。
