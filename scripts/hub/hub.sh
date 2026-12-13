#!/usr/bin/env bash
# WorkDaddy Hub 总控：hub.sh <wake|stop> <profile>
#   wake  唤醒对应产品（daemon + 客户端 CDP 重启 + 注入），复用 relaunch-with-cdp.sh
#   stop  停止对应产品（bootout daemon launchd 项 + 退出客户端 App）
set -u
DIR="$(cd "$(dirname "$0")" && pwd)"          # .../WorkDaddy Hub.app/Contents/Resources
SCRIPTS="$DIR/scripts"
ACTION="${1:-}"
PROFILE="${2:-}"
LOG_DIR="$HOME/Library/Application Support/WorkDaddy"
mkdir -p "$LOG_DIR"

case "$PROFILE" in
  workbuddy-cn|workbuddy-ai|codebuddy-cn|codebuddy-intl) ;;
  *) echo "用法: hub.sh <wake|stop> <workbuddy-cn|workbuddy-ai|codebuddy-cn|codebuddy-intl>" >&2; exit 2 ;;
esac

# 产品对应的宿主客户端 App 名（/Applications 下）
case "$PROFILE" in
  workbuddy-cn)   APP_NAME="WorkBuddy" ;;
  workbuddy-ai)   APP_NAME="WorkBuddy AI" ;;
  codebuddy-cn)   APP_NAME="CodeBuddy CN" ;;
  codebuddy-intl) APP_NAME="CodeBuddy" ;;
esac

# daemon 端口（与 profiles.js 默认一致，stop 兜底按端口杀进程）
case "$PROFILE" in
  workbuddy-cn)   PORT=47832 ;;
  workbuddy-ai)   PORT=47833 ;;
  codebuddy-cn)   PORT=47834 ;;
  codebuddy-intl) PORT=47835 ;;
esac

LABEL="com.workbuddy.workdaddy.${PROFILE}"

case "$ACTION" in
  wake)
    # 预置应答：①主菜单选 1（启动并启用 CDP）；②「退出客户端并 CDP 重启」确认 y；
    # ③账号恢复编号 1（若走恢复分支）；多余行被忽略。
    printf '1\ny\n1\ny\n' | WBSWITCH_PROFILE="$PROFILE" bash "$SCRIPTS/relaunch-with-cdp.sh" >> "$LOG_DIR/hub.log" 2>&1
    rc=$?
    echo "$(date '+%F %T') wake $PROFILE rc=$rc" >> "$LOG_DIR/hub.log"
    exit $rc
    ;;
  stop)
    # 1) 先 bootout launchd 项（解除 KeepAlive，同时停掉 daemon）
    launchctl bootout "gui/$(id -u)" "$HOME/Library/LaunchAgents/${LABEL}.plist" 2>/dev/null || true
    launchctl remove "$LABEL" 2>/dev/null || true
    # 2) 退出客户端 App（容忍未运行的情况）
    osascript -e "quit app \"${APP_NAME}\"" >/dev/null 2>&1 || true
    # 3) 兜底：按端口清理残留 daemon 进程
    #    只杀 LISTEN 状态的监听进程；若列出全部连接，会把恰好连着该端口
    #    做状态探测的 Hub 自身也误杀（Hub 每几秒探测一次 /api/status）
    PIDS=$(lsof -ti tcp:"$PORT" -sTCP:LISTEN 2>/dev/null || true)
    if [ -n "$PIDS" ]; then
      for p in $PIDS; do
        [ "$p" = "$$" ] && continue
        kill "$p" 2>/dev/null || true
      done
    fi
    pkill -f "WorkDaddy/profiles/${PROFILE}" 2>/dev/null || true
    echo "$(date '+%F %T') stop $PROFILE done" >> "$LOG_DIR/hub.log"
    exit 0
    ;;
  *)
    echo "用法: hub.sh <wake|stop> <profile>" >&2
    exit 2
    ;;
esac
