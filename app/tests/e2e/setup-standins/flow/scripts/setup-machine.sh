#!/bin/sh
# setup-machine.sh --only STEP... --json, as S2 has it: one JSON line per step on stdout, the rest on stderr.
# "Installing" copies a stand-in from later/ onto PATH.
set -eu
# The app on Linux first asks what the system is and whether its packages are there (src/main/setup-linux.ts): an
# Ubuntu whose packages count as there once the stand-in Mac's Command Line Tools are (the same clt state).
case " $* " in
  *" --dry-run "*)
    for a in "$@"; do
      case "$a" in
        system) printf '{"step": "system", "state": "ok", "message": "Ubuntu 24.04.1 LTS · x86_64"}\n' ;;
        packages) if [ -f "$FLOW_SETUP_STATE/clt" ]; then printf '{"step": "packages", "state": "ok", "message": "all there"}\n'
          else printf '{"step": "packages", "state": "add", "message": "git python3"}\n'; fi ;;
      esac
    done
    exit 0 ;;
esac
while [ $# -gt 0 ]; do
  case "$1" in
    --only) shift; step="$1"
      case "$step" in
        homebrew) tool=brew ;; node) tool=npx ;; orbstack) tool=docker; mkdir -p "$FLOW_APP_APPLICATIONS/OrbStack.app" ;;
        antigravity) tool=agy ;;
        *) tool="$step" ;;
      esac
      echo "==> Installing $step" >&2
      sleep 0.3
      # A test can make one install fail once: $FLOW_SETUP_STATE/fail-<step> holds the message.
      if [ -f "$FLOW_SETUP_STATE/fail-$step" ]; then
        msg=$(cat "$FLOW_SETUP_STATE/fail-$step"); rm -f "$FLOW_SETUP_STATE/fail-$step"
        echo "curl: (6) Could not resolve host" >&2
        printf '{"step": "%s", "state": "failed", "message": "%s"}\n' "$step" "$msg"
        exit 1
      fi
      if [ "$step" = packages ]; then touch "$FLOW_SETUP_STATE/clt"
      else cp "$FLOW_SETUP_LATER/$tool" "$FLOW_SETUP_BIN/$tool"; chmod +x "$FLOW_SETUP_BIN/$tool"; fi
      printf '{"step": "%s", "state": "done", "message": "installed %s"}\n' "$step" "$step" ;;
  esac
  shift
done
