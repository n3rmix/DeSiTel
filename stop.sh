#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
PID_FILE="${DESITEL_PID_FILE:-$ROOT_DIR/.run/desitel.pid}"

if [[ ! -f "$PID_FILE" ]]; then
  echo "DeSiTel is not running (no PID file at $PID_FILE)."
  exit 0
fi

pid="$(tr -d '[:space:]' < "$PID_FILE" 2>/dev/null || true)"

if [[ ! "$pid" =~ ^[0-9]+$ ]]; then
  rm -f "$PID_FILE"
  echo "DeSiTel is not running (removed an invalid PID file)."
  exit 0
fi

if ! kill -0 "$pid" 2>/dev/null; then
  rm -f "$PID_FILE"
  echo "DeSiTel is not running (removed a stale PID file)."
  exit 0
fi

if [[ -d "/proc/$pid" ]]; then
  cmdline="$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null || true)"
  proc_cwd="$(readlink -f "/proc/$pid/cwd" 2>/dev/null || true)"
  if [[ "$proc_cwd" != "$ROOT_DIR" || "$cmdline" != *"server/index.js"* ]]; then
    echo "Error: PID $pid is not this DeSiTel server; refusing to stop it." >&2
    echo "Inspect PID $pid and remove $PID_FILE manually if it is stale." >&2
    exit 1
  fi
fi

kill -TERM "$pid" 2>/dev/null || true

for _ in $(seq 1 50); do
  if ! kill -0 "$pid" 2>/dev/null; then
    break
  fi
  sleep 0.2
done

if kill -0 "$pid" 2>/dev/null; then
  echo "DeSiTel did not stop within 10 seconds; sending SIGKILL." >&2
  kill -KILL "$pid" 2>/dev/null || true
  sleep 0.2
fi

rm -f "$PID_FILE"
echo "DeSiTel stopped."
