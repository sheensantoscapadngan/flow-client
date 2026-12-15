#!/bin/sh
# Refuses to publish private text. scripts/install-hooks.sh makes it the pre-commit hook; run it by hand with
# --all to check every tracked file. It looks for:
#   1. words from your private deny list: one case-insensitive extended regex per line ("#" starts a comment),
#      kept OUTSIDE this repository (default ~/.config/flow/publish-denylist; FLOW_DENYLIST overrides), so the
#      list itself is never published (LICENSE is exempt: it names the copyright holder);
#   2. secrets, with gitleaks (installed, or its Docker image).
set -eu
ROOT="$(git rev-parse --show-toplevel)"
LIST="${FLOW_DENYLIST:-$HOME/.config/flow/publish-denylist}"
cd "$ROOT"
mode="${1:-staged}"
if [ "$mode" = "--all" ]; then files="$(git ls-files)"; else files="$(git diff --cached --name-only --diff-filter=ACMR)"; fi
[ -n "$files" ] || exit 0
status=0
patterns="$(mktemp)"
trap 'rm -f "$patterns"' EXIT
if [ -f "$LIST" ]; then
  grep -v -E '^[[:space:]]*(#|$)' "$LIST" > "$patterns" || true
else
  echo "check-publish: no deny list at $LIST; only the secret scan runs" >&2
fi
if [ -s "$patterns" ]; then
  hits="$(printf '%s\n' "$files" | while IFS= read -r f; do
    [ -f "$f" ] || continue
    # LICENSE names the copyright holder, which a personal deny list may hold on purpose.
    [ "$f" = LICENSE ] && continue
    if [ "$mode" = "--all" ]; then cat "$f"; else git show ":$f"; fi | grep -n -i -E -f "$patterns" | sed "s|^|$f:|"
  done || true)"
  if [ -n "$hits" ]; then
    echo "check-publish: private words found (deny list $LIST):" >&2
    printf '%s\n' "$hits" >&2
    status=1
  fi
fi
if command -v gitleaks >/dev/null 2>&1; then
  gitleaks dir --no-banner --redact "$ROOT" >&2 || status=1
elif command -v docker >/dev/null 2>&1; then
  docker run --rm -v "$ROOT:/repo:ro" ghcr.io/gitleaks/gitleaks:v8.24.2 dir --no-banner --redact /repo >&2 || status=1
else
  echo "check-publish: gitleaks not available (install it or Docker); secret scan skipped" >&2
  status=1
fi
exit $status
