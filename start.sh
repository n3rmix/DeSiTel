#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
cd "$ROOT_DIR"

NODE_BIN="${NODE_BIN:-node}"
PORT="${PORT:-5000}"
PID_FILE="${DESITEL_PID_FILE:-$ROOT_DIR/.run/desitel.pid}"
LOG_FILE="${DESITEL_LOG_FILE:-$ROOT_DIR/logs/desitel.log}"
HEALTH_URL="http://127.0.0.1:${PORT}/api/health"

if ! command -v "$NODE_BIN" >/dev/null 2>&1; then
  echo "Error: node was not found in PATH. Install Node.js or set NODE_BIN." >&2
  exit 1
fi

if [[ ! -d "$ROOT_DIR/node_modules" ]]; then
  echo "Error: dependencies are not installed. Run 'npm install' first." >&2
  exit 1
fi

is_running() {
  local pid="$1"
  [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null
}

if [[ -f "$PID_FILE" ]]; then
  pid="$(tr -d '[:space:]' < "$PID_FILE" 2>/dev/null || true)"
  if is_running "$pid"; then
    echo "DeSiTel is already running (PID $pid) on http://localhost:${PORT}."
    exit 0
  fi
  rm -f "$PID_FILE"
fi

if command -v curl >/dev/null 2>&1 && curl -fsS --max-time 1 "$HEALTH_URL" >/dev/null 2>&1; then
  echo "Error: something is already answering on http://localhost:${PORT}, but no matching PID file was found." >&2
  echo "Stop that process first, or choose another port with PORT=<port> ./start.sh." >&2
  exit 1
fi

mkdir -p "$(dirname -- "$PID_FILE")" "$(dirname -- "$LOG_FILE")"
touch "$LOG_FILE"

if command -v setsid >/dev/null 2>&1; then
  setsid "$NODE_BIN" "$ROOT_DIR/server/index.js" >>"$LOG_FILE" 2>&1 </dev/null &
else
  nohup "$NODE_BIN" "$ROOT_DIR/server/index.js" >>"$LOG_FILE" 2>&1 </dev/null &
fi
pid=$!
disown "$pid" 2>/dev/null || true
printf '%s\n' "$pid" > "$PID_FILE"

if command -v curl >/dev/null 2>&1; then
  ready=0
  for _ in $(seq 1 40); do
    if ! is_running "$pid"; then
      break
    fi
    if curl -fsS --max-time 1 "$HEALTH_URL" >/dev/null 2>&1; then
      ready=1
      break
    fi
    sleep 0.2
  done

  if [[ "$ready" -ne 1 ]]; then
    if is_running "$pid"; then
      echo "Error: DeSiTel did not become healthy within 8 seconds. Stopping PID $pid." >&2
      kill -TERM "$pid" 2>/dev/null || true
    else
      echo "Error: DeSiTel failed to start. Last log lines:" >&2
    fi
    rm -f "$PID_FILE"
    tail -n 20 "$LOG_FILE" >&2 || true
    exit 1
  fi
else
  sleep 1
  if ! is_running "$pid"; then
    rm -f "$PID_FILE"
    echo "Error: DeSiTel failed to start. Last log lines:" >&2
    tail -n 20 "$LOG_FILE" >&2 || true
    exit 1
  fi
fi

echo "DeSiTel started (PID $pid) on http://localhost:${PORT}."
echo "Log: $LOG_FILE"
