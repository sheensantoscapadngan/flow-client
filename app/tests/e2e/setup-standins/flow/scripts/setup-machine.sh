#!/bin/sh
# setup-machine.sh --only STEP... --json, as S2 has it: one JSON line per step on stdout, the rest on stderr.
# "Installing" copies a stand-in from later/ onto PATH.
set -eu
while [ $# -gt 0 ]; do
  case "$1" in
    --only) shift; step="$1"
      case "$step" in
        homebrew) tool=brew ;; node) tool=npx ;; orbstack) tool=docker; mkdir -p "$FLOW_APP_APPLICATIONS/OrbStack.app" ;;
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
      cp "$FLOW_SETUP_LATER/$tool" "$FLOW_SETUP_BIN/$tool"; chmod +x "$FLOW_SETUP_BIN/$tool"
      printf '{"step": "%s", "state": "done", "message": "installed %s"}\n' "$step" "$step" ;;
  esac
  shift
done
