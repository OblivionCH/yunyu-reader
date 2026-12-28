#!/usr/bin/env bash
# 构建签名 Release APK（通用模块）
# 用法：bash tools/build-apk.sh
# 工具链发现顺序：环境变量（CI/本机已配） → 本机已知目录（F:/小游戏/.tools）
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP_SLUG="yunyu-reader"

if [ -z "${JAVA_HOME:-}" ] && [ -d "F:/小游戏/.tools/jdk21/jdk-21" ]; then
  export JAVA_HOME="F:/小游戏/.tools/jdk21/jdk-21"
fi
if [ -n "${JAVA_HOME:-}" ]; then export PATH="$JAVA_HOME/bin:$PATH"; fi

if [ -z "${ANDROID_HOME:-}" ] && [ -d "F:/小游戏/.tools/android-sdk/platforms" ]; then
  export ANDROID_HOME="F:/小游戏/.tools/android-sdk"
fi
if [ -n "${ANDROID_HOME:-}" ]; then
  export ANDROID_SDK_ROOT="$ANDROID_HOME"
  export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$PATH"
fi

if [ -z "${JAVA_HOME:-}" ] || ! command -v java >/dev/null 2>&1; then
  echo "错误：未找到 JDK（需要 Java 21+），请设置 JAVA_HOME" >&2; exit 1
fi
if [ -z "${ANDROID_HOME:-}" ] || [ ! -d "$ANDROID_HOME/platforms" ]; then
  echo "错误：未找到 Android SDK，请设置 ANDROID_HOME" >&2; exit 1
fi

cd "$ROOT"
npx cap sync android
cd "$ROOT/android"
chmod +x gradlew
./gradlew assembleRelease
mkdir -p "$ROOT/dist"
OUT="app/build/outputs/apk/release/app-release.apk"
if [ ! -s "$OUT" ]; then echo "错误：未生成 $OUT" >&2; exit 1; fi
cp "$OUT" "$ROOT/dist/$APP_SLUG.apk"
echo "APK: $ROOT/dist/$APP_SLUG.apk"
echo "提示：本地构建与 CI 构建的 APK 字节通常不同（时间戳等），发版/上架请使用从 GitHub Release 拉回的那一份"
