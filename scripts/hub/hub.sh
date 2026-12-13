#!/usr/bin/env bash
# WorkDaddy Hub 总控：hub.sh <profile>
# 由悬浮组件调用，唤醒对应产品（daemon + 客户端 CDP 重启 + 注入）。
# 内部直接复用 relaunch-with-cdp.sh 全套链路；预置交互应答实现无人值守。
set -u
DIR="$(cd "$(dirname "$0")" && pwd)"          # .../WorkDaddy Hub.app/Contents/Resources
SCRIPTS="$DIR/scripts"
PROFILE="${1:-}"
LOG_DIR="$HOME/Library/Application Support/WorkDaddy"
mkdir -p "$LOG_DIR"

case "$PROFILE" in
  workbuddy-cn|workbuddy-ai|codebuddy-cn|codebuddy-intl) ;;
  *) echo "用法: hub.sh <workbuddy-cn|workbuddy-ai|codebuddy-cn|codebuddy-intl>" >&2; exit 2 ;;
esac

# 预置应答：①主菜单选 1（启动并启用 CDP）；②「退出客户端并 CDP 重启」确认 y；
# ③账号恢复编号 1（若走恢复分支）；多余行被忽略。
printf '1\ny\n1\ny\n' | WBSWITCH_PROFILE="$PROFILE" bash "$SCRIPTS/relaunch-with-cdp.sh" >> "$LOG_DIR/hub.log" 2>&1
rc=$?
echo "$(date '+%F %T') wake $PROFILE rc=$rc" >> "$LOG_DIR/hub.log"
exit $rc
