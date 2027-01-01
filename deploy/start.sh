#!/usr/bin/env bash
# 启动 reach-ai-cloud。容器环境没有 systemd，所以用 setsid 让进程脱离当前 shell。
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

NODE_BIN="${NODE_BIN:-/opt/nodejs/22/bin/node}"
[ -x "$NODE_BIN" ] || NODE_BIN="$(command -v node)"
if [ -z "${NODE_BIN:-}" ] || [ ! -x "$NODE_BIN" ]; then
  echo "找不到 node，请设置 NODE_BIN" >&2
  exit 1
fi

mkdir -p runtime/logs

# 已有实例就不重复起
PID="$(pgrep -f 'src/server.mjs' | head -1 || true)"
if [ -n "$PID" ]; then
  echo "已在运行 pid=$PID"
  exit 0
fi

setsid "$NODE_BIN" src/server.mjs >> runtime/logs/server.log 2>&1 < /dev/null &
sleep 1

NEW="$(pgrep -f 'src/server.mjs' | head -1 || true)"
if [ -n "$NEW" ]; then
  echo "已启动 pid=$NEW"
else
  echo "启动失败，看 runtime/logs/server.log" >&2
  exit 1
fi
