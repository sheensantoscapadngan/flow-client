#!/bin/sh
# Refuses to publish private text. scripts/install-hooks.sh makes it the pre-commit hook (staged files) and the
# commit-msg hook (`--message FILE`: the commit message, which also becomes the release notes); run it by hand with
# --all to check every tracked file, as `npm run release` does before publishing. It looks for:
#   1. words from your private deny list: one case-insensitive extended regex per line ("#" starts a comment),
#      kept OUTSIDE this repository (default ~/.config/flow/publish-denylist; FLOW_DENYLIST overrides), so the
#      list itself is never published (LICENSE is exempt: it names the copyright holder);
#   2. secrets, with gitleaks (installed, or its Docker image).
set -eu
ROOT="$(git rev-parse --show-toplevel)"
LIST="${FLOW_DENYLIST:-$HOME/.config/flow/publish-denylist}"
cd "$ROOT"
mode="${1:-staged}"
status=0
patterns="$(mktemp)"
trap 'rm -f "$patterns"' EXIT
if [ -f "$LIST" ]; then
  grep -v -E '^[[:space:]]*(#|$)' "$LIST" > "$patterns" || true
else
  echo "check-publish: no deny list at $LIST; only the secret scan runs" >&2
fi
if [ "$mode" = "--message" ]; then
  # A commit message: the deny list only (gitleaks scans files). Git's own comment lines are not part of it.
  [ -s "$patterns" ] || exit 0
  hits="$(grep -v '^#' "$2" | grep -n -i -E -f "$patterns" || true)"
  if [ -n "$hits" ]; then
    echo "check-publish: private words in the commit message (deny list $LIST):" >&2
    printf '%s\n' "$hits" >&2
    exit 1
  fi
  exit 0
fi
if [ "$mode" = "--all" ]; then files="$(git ls-files)"; else files="$(git diff --cached --name-only --diff-filter=ACMR)"; fi
[ -n "$files" ] || exit 0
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
# The secret scan reads what would be published, not the working folder: the index (every tracked file, with what is
# staged), exported to a temporary folder, so node_modules, builds and test output are not scanned. .gitleaks.toml
# names the invented values tests use on purpose.
tree="$(mktemp -d)"
trap 'rm -f "$patterns"; rm -rf "$tree"' EXIT
git checkout-index -a --prefix="$tree/"
if command -v gitleaks >/dev/null 2>&1; then
  gitleaks dir --no-banner --redact --config "$tree/.gitleaks.toml" "$tree" >&2 || status=1
elif command -v docker >/dev/null 2>&1; then
  docker run --rm -v "$tree:/repo:ro" ghcr.io/gitleaks/gitleaks:v8.24.2 dir --no-banner --redact \
    --config /repo/.gitleaks.toml /repo >&2 || status=1
else
  echo "check-publish: gitleaks not available (install it or Docker); secret scan skipped" >&2
  status=1
fi
exit $status
