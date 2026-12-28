/* 升级配置（模板）：GitHub 维护版本清单 releases/version.json 与 Release 资产；
 * APK 下载只走 GitHub 镜像站，不走 github.com 直链。
 *
 * 发布新版本：
 *   1. 改 android/app/build.gradle 的 versionCode（必须递增）与 versionName，并同步本文件 appVersion
 *   2. 写 releases/notes/<版本号>.md
 *   3. commit → git tag vX.Y.Z && git push --tags
 * GitHub Actions 自动签名构建、生成 version.json 并发布 Release。
 */
window.UPDATER_CONFIG = {
  appVersion: '1.0.0',                 /* 与 build.gradle versionName 保持一致（原生端实际以 getVersion() 为准） */
  githubRepo: 'OblivionCH/yunyu-reader',              /* owner/repo */
  /* 占位符：{repo} {version} {tag} {file} */
  mirrors: [
    { name: 'gh-proxy 镜像', url: 'https://gh-proxy.com/https://github.com/{repo}/releases/download/v{version}/{file}' },
    { name: 'ghproxy 镜像', url: 'https://ghproxy.net/https://github.com/{repo}/releases/download/v{version}/{file}' },
    { name: 'CDN 镜像', url: 'https://cdn.gh-proxy.com/https://github.com/{repo}/releases/download/v{version}/{file}' }
  ],
  checkOnStart: true
};
