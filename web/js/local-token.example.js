// 云屿读书 · 本机构建凭据示例
// 用法：复制本文件为 web/js/local-token.js（该文件已被 .gitignore 忽略，不会提交到公开仓库），
//      把值换成自己的 Fine-grained Token（只授权书库仓库，权限只需 Contents: Read and write）。
// 生效范围：只在 APK（Capacitor 原生壳，isNativePlatform() 为真）中作为内置默认 Token；
//          公开 H5 / 本机 H5 预览不会启用（避免凭据进入公开页面、也不影响无 Token 的测试）。
// 注意：APK 分发后 token 可被解包获得，有效期到期后需重新生成并重新打包。
export const BUILTIN_GH_TOKEN = 'github_pat_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx';
