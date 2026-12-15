#!/bin/sh
# Every listener binds to 127.0.0.1: with host networking that is the host's loopback, so only this machine
# (and your SSH tunnel) can reach the browser. Never change these to 0.0.0.0.
set -eu
export DISPLAY=:99
# A container restarted after a reboot keeps its filesystem, and Xvfb refuses a display whose lock file survives.
rm -f /tmp/.X99-lock /tmp/.X11-unix/X99
Xvfb :99 -screen 0 "${SCREEN_GEOMETRY:-1600x1000x24}" -nolisten tcp &
sleep 1
fluxbox >/dev/null 2>&1 &
x11vnc -display :99 -localhost -forever -shared -nopw -quiet -rfbport "${VNC_PORT:-5900}" >/dev/null 2>&1 &
websockify --web /usr/share/novnc "127.0.0.1:${NOVNC_PORT:-6080}" "127.0.0.1:${VNC_PORT:-5900}" >/dev/null 2>&1 &
BROWSER="$(command -v google-chrome-stable || command -v chromium)"
EXTRA=""
# Chrome's sandbox needs user namespaces: compose.yml's seccomp profile allows them, but a host can still block them
# (Ubuntu 24.04's AppArmor default).
# Only turn it off if Chrome will not start otherwise.
[ "${CHROME_NO_SANDBOX:-0}" = 1 ] && EXTRA="--no-sandbox"
while true; do
  # A separate --user-data-dir is required: Chrome refuses remote debugging on its default profile.
  "$BROWSER" $EXTRA --remote-debugging-port="${CDP_PORT:-9222}" --remote-debugging-address=127.0.0.1 \
    --user-data-dir=/profile --no-first-run --no-default-browser-check --disable-dev-shm-usage \
    --start-maximized "${START_URL:-about:blank}" || true
  # Closing the window (or a crash) brings it back.
  sleep 2
done
