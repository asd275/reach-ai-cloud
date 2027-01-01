#!/usr/bin/env bash
# 停止 reach-ai-cloud（只停服务进程，不动 Chromium/Xvfb，避免下次启动更慢）
set -uo pipefail

PIDS="$(pgrep -f 'src/server.mjs' || true)"
if [ -z "$PIDS" ]; then
  echo "没在运行"
  exit 0
fi
echo "停止: $PIDS"
echo "$PIDS" | xargs -r kill
sleep 1
LEFT="$(pgrep -f 'src/server.mjs' || true)"
if [ -n "$LEFT" ]; then
  echo "仍有残留，强制结束: $LEFT"
  echo "$LEFT" | xargs -r kill -9
fi
echo "已停止"
