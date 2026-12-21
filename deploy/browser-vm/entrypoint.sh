#!/usr/bin/env bash
# A desktop for the agent's browser: a virtual screen (Xvfb) with a real, headed Chrome on it, its profile on
# disk so sign-ins persist, and the Chrome DevTools port the Astra browser tools attach to.
#
#   MODE=agent  (default)  Chrome with the debugging port open. Astra drives it: ASTRA_BROWSER_CDP_URL=http://127.0.0.1:9222
#   MODE=login             Chrome with NO debugging port, plus a viewer (noVNC) at http://127.0.0.1:6080/vnc.html, so you can
#                          sign in to Google/Instagram in a normal, un-automated browser. Close it, then start MODE=agent
#                          with the same profile and the sign-in is already there.
#
# Settings (environment): CHROME_BIN, PROFILE_DIR, CDP_PORT, CDP_PUBLIC, SCREEN, DISPLAY_NUM, NOVNC_PORT, CHROME_FLAGS
set -euo pipefail

: "${DISPLAY_NUM:=99}" "${SCREEN:=1440x900x24}" "${CHROME_BIN:=google-chrome-stable}" "${PROFILE_DIR:=/profile}"
: "${MODE:=agent}" "${CDP_PORT:=9222}" "${CDP_PUBLIC:=1}" "${NOVNC_PORT:=6080}" "${CHROME_FLAGS:=}"
export DISPLAY=":${DISPLAY_NUM}"
mkdir -p "$PROFILE_DIR"
trap 'kill $(jobs -p) 2>/dev/null || true' EXIT

Xvfb "$DISPLAY" -screen 0 "$SCREEN" -nolisten tcp >/dev/null 2>&1 &
for _ in $(seq 1 50); do [ -S "/tmp/.X11-unix/X${DISPLAY_NUM}" ] && break; sleep 0.1; done
[ -S "/tmp/.X11-unix/X${DISPLAY_NUM}" ] || { echo "Xvfb did not start" >&2; exit 1; }

W="${SCREEN%%x*}"; H="${SCREEN#*x}"; H="${H%%x*}"
# shellcheck disable=SC2206
COMMON=(--user-data-dir="$PROFILE_DIR" --no-first-run --no-default-browser-check --disable-dev-shm-usage
        --window-position=0,0 --window-size="${W},${H}" --password-store=basic ${CHROME_FLAGS})

if [ "$MODE" = "login" ]; then
  command -v x11vnc >/dev/null && x11vnc -display "$DISPLAY" -forever -shared -nopw -localhost -quiet >/dev/null 2>&1 &
  command -v websockify >/dev/null && websockify --web /usr/share/novnc "$NOVNC_PORT" localhost:5900 >/dev/null 2>&1 &
  echo "Sign in at http://127.0.0.1:${NOVNC_PORT}/vnc.html, then stop this container and start MODE=agent." >&2
  exec "$CHROME_BIN" "${COMMON[@]}" "${1:-about:blank}"
fi

# Live desktop for the person (noVNC), only when a password is set.
if [ -n "${VNC_PASSWORD:-}" ]; then
  x11vnc -display "$DISPLAY" -forever -shared -passwd "$VNC_PASSWORD" -localhost -noxdamage -wait 10 -defer 10 -quiet >/dev/null 2>&1 &
  websockify --web /usr/share/novnc "$NOVNC_PORT" localhost:5900 >/dev/null 2>&1 &
fi

if [ "$CDP_PUBLIC" = "1" ] && command -v socat >/dev/null; then
  # Chrome only listens on 127.0.0.1; socat makes the port reachable from outside the container.
  "$CHROME_BIN" "${COMMON[@]}" --remote-debugging-port=9223 about:blank &
  CHROME_PID=$!
  socat "TCP-LISTEN:${CDP_PORT},fork,reuseaddr,bind=0.0.0.0" TCP:127.0.0.1:9223 &
else
  "$CHROME_BIN" "${COMMON[@]}" --remote-debugging-port="${CDP_PORT}" about:blank &
  CHROME_PID=$!
fi
wait "$CHROME_PID"
