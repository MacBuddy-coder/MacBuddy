#!/usr/bin/env bash
# 构建 WorkDaddy Hub.app（四合一悬浮启动器）
# 用法: bash scripts/build-hub-app.sh [--dmg]
# 产物: release/macos/WorkDaddy Hub.app（可选 workdaddyhub-<ver>.dmg）
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HUB_SRC="$ROOT/scripts/hub"
VER="$(grep -m1 -E "DAEMON_VERSION *= *'" "$ROOT/scripts/daemon.js" | sed "s/.*'\([^']*\)'.*/\1/")"
OUT="$ROOT/release/macos"
APP_NAME="WorkDaddy Hub"
APP="$OUT/$APP_NAME.app"

echo "==> 版本: $VER"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/scripts" "$OUT"

# ---------- Info.plist ----------
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>WorkDaddy Hub</string>
  <key>CFBundleDisplayName</key><string>WorkDaddy Hub</string>
  <key>CFBundleIdentifier</key><string>com.workbuddy.workdaddy-hub</string>
  <key>CFBundleVersion</key><string>$VER</string>
  <key>CFBundleShortVersionString</key><string>$VER</string>
  <key>CFBundleExecutable</key><string>WorkDaddyHub</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
PLIST

# ---------- Swift 编译（arm64；x86_64 可用则出 universal）----------
echo "==> 编译 HubLauncher"
BIN="$APP/Contents/MacOS/WorkDaddyHub"
swiftc -O -target arm64-apple-macos12.0 "$HUB_SRC/HubLauncher.swift" -o "$BIN"
if clang -arch x86_64 -c /dev/null -o /dev/null 2>/dev/null && \
   swiftc -O -target x86_64-apple-macos12.0 "$HUB_SRC/HubLauncher.swift" -o "$BIN.x86_64" 2>/dev/null; then
  lipo -create "$BIN" "$BIN.x86_64" -output "$BIN" && rm -f "$BIN.x86_64"
  echo "==> universal (arm64 + x86_64)"
else
  rm -f "$BIN.x86_64"
  echo "==> arm64 only"
fi

# ---------- 资源：全套脚本 + hub 总控 ----------
cp -R "$ROOT/scripts/"*.js "$APP/Contents/Resources/scripts/"
[ -d "$ROOT/scripts/lib" ] && cp -R "$ROOT/scripts/lib" "$APP/Contents/Resources/scripts/"
[ -d "$ROOT/scripts/assets" ] && cp -R "$ROOT/scripts/assets" "$APP/Contents/Resources/scripts/"
cp "$ROOT/scripts/relaunch-with-cdp.sh" "$APP/Contents/Resources/scripts/"
cp "$HUB_SRC/hub.sh" "$APP/Contents/Resources/hub.sh"
chmod +x "$APP/Contents/Resources/hub.sh" "$APP/Contents/MacOS/WorkDaddyHub"

# ---------- 签名 ----------
codesign --force --deep -s - "$APP" 2>/dev/null || true

echo "==> 完成: $APP"
if [ "${1:-}" = "--dmg" ]; then
  DMG="$OUT/workdaddyhub-$VER.dmg"
  rm -f "$DMG"
  mkdir -p /tmp/hub-dmg && rm -rf /tmp/hub-dmg && mkdir -p /tmp/hub-dmg
  cp -R "$APP" /tmp/hub-dmg/
  ln -sf /Applications /tmp/hub-dmg/Applications
  hdiutil create -volname "WorkDaddy Hub" -srcfolder /tmp/hub-dmg -ov -format UDZO "$DMG" -quiet
  rm -rf /tmp/hub-dmg
  echo "==> DMG: $DMG"
  shasum -a 256 "$DMG"
fi
