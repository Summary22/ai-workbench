#!/bin/zsh
# 构建 AI 工作台.app（原生 macOS，无 Electron）
# v2：便签/菜单栏/OneAPI 登录 + 单页 Today
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
WEB="$ROOT/refactor"
APP_NAME="AI 工作台"
BUILD="$ROOT/build"
APP="$BUILD/$APP_NAME.app"

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/web/data" "$APP/Contents/Resources/scripts"

echo "编译 Objective-C 壳…"
clang -fobjc-arc -O2 \
  -framework Cocoa -framework WebKit -framework QuartzCore -framework CoreGraphics -framework Security -framework UserNotifications \
  "$HERE/main.m" \
  "$HERE/StickyPanel.m" \
  "$HERE/StatusBar.m" \
  "$HERE/AlertCenter.m" \
  "$HERE/OneAPIAuth.m" \
  -o "$APP/Contents/MacOS/AIWorkbench"

cp "$HERE/Info.plist" "$APP/Contents/Info.plist"
cp "$HERE/AppIcon.icns" "$APP/Contents/Resources/AppIcon.icns"

echo "打包 Web 资源（refactor/）…"
cp "$WEB/index.html" "$WEB/sticky.html" "$APP/Contents/Resources/web/"
cp -R "$WEB/css" "$WEB/js" "$APP/Contents/Resources/web/"
# 首启只放空种子，绝不打包真实会话/路径/额度
cp "$HERE/seed/workbench-data.js" "$APP/Contents/Resources/web/data/workbench-data.js"
cp "$ROOT/scripts/collect.py" "$ROOT/scripts/ops_health.py" "$APP/Contents/Resources/scripts/"
cp "$ROOT/config.example.json" "$APP/Contents/Resources/"
[ -f "$ROOT/README.md" ] && cp "$ROOT/README.md" "$APP/Contents/Resources/"
[ -f "$ROOT/REFACTOR.md" ] && cp "$ROOT/REFACTOR.md" "$APP/Contents/Resources/"

echo "签名…"
codesign --force --deep --sign - "$APP"

DEST="$HOME/Desktop/$APP_NAME.app"
rm -rf "$DEST"
ditto "$APP" "$DEST"

echo "完成：$DEST"
du -sh "$DEST"
