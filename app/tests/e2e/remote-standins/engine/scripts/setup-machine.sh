#!/bin/sh
# setup-machine.sh [--only STEP]... [--dry-run] [--json], as the real one answers on Ubuntu: one JSON line per step on
# stdout. "Installing" copies a stand-in from later/ onto PATH; an install as root needs sudo -A with the password
# in $FLOW_SETUP_STATE/sudo-password, as sudo would ask for it.
set -u
S="$FLOW_SETUP_STATE"
dry=0; steps=""
while [ $# -gt 0 ]; do
  case "$1" in --only) shift; steps="$steps $1" ;; --dry-run) dry=1 ;; esac
  shift
done
line() { printf '{"step": "%s", "state": "%s", "message": "%s"}\n' "$1" "$2" "$3"; }
root() {
  [ "$(id -u)" = 0 ] && return 0
  [ -n "${SUDO_ASKPASS:-}" ] && [ "$("$SUDO_ASKPASS")" = "$(cat "$S/sudo-password" 2>/dev/null)" ] && return 0
  echo "sudo: a terminal is required to read the password" >&2
  return 1
}
failed=0
put() { cp "$FLOW_SETUP_LATER/$1" "$FLOW_SETUP_BIN/$1"; chmod +x "$FLOW_SETUP_BIN/$1"; }
for step in $steps; do
  case "$step" in
    system)
      if [ -f "$S/unsupported" ]; then line system failed "$(cat "$S/unsupported")"; exit 1; fi
      line system ok "Ubuntu 24.04.1 LTS · x86_64" ;;
    packages)
      if [ -f "$S/packages" ]; then line packages ok "git, python3, tmux, rsync, ffmpeg, curl"
      elif [ "$dry" = 1 ]; then line packages add "tmux rsync ffmpeg"
      else echo "==> apt-get install -y -qq tmux rsync ffmpeg" >&2; sleep 0.3
        if root; then touch "$S/packages"; line packages done "tmux rsync ffmpeg"; else line packages failed "tmux rsync ffmpeg"; failed=1; fi
      fi ;;
    docker-start)
      if root; then (sleep 1; touch "$S/docker.running") >/dev/null 2>&1 & line docker-start done "Start Docker, and start it at boot (systemctl enable --now docker)"
      else line docker-start failed "Start Docker"; failed=1; fi ;;
    docker-group) line docker-group ok "in the docker group" ;;
    claude|playwright-ffmpeg|path)
      [ "$step" = claude ] && put claude
      line "$step" done "$step" ;;
    *)
      tool="$step"; [ "$step" = node ] && tool=npx
      echo "==> Installing $step" >&2; sleep 0.2
      if root; then put "$tool"; line "$step" done "$step"; else line "$step" failed "$step"; failed=1; fi ;;
  esac
done
exit "$failed"
