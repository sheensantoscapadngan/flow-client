#!/bin/sh
# Makes scripts/check-publish.sh this clone's pre-commit hook (the staged files) and commit-msg hook (the message).
# Hooks are local to a clone, shared by its worktrees; rerun after cloning. Works from a worktree too, where .git is
# a file: git says where the hooks folder is.
set -eu
ROOT="$(git rev-parse --show-toplevel)"
HOOKS="$(git rev-parse --path-format=absolute --git-path hooks)"
mkdir -p "$HOOKS"
# The script is found from whichever worktree commits, so a worktree removed later leaves no broken hook.
printf '#!/bin/sh\nexec "$(git rev-parse --show-toplevel)/scripts/check-publish.sh"\n' > "$HOOKS/pre-commit"
printf '#!/bin/sh\nexec "$(git rev-parse --show-toplevel)/scripts/check-publish.sh" --message "$1"\n' > "$HOOKS/commit-msg"
chmod +x "$HOOKS/pre-commit" "$HOOKS/commit-msg"
echo "hooks installed in $HOOKS: pre-commit and commit-msg run scripts/check-publish.sh"
[ -f "${FLOW_DENYLIST:-$HOME/.config/flow/publish-denylist}" ] || \
  echo "note: no deny list at ${FLOW_DENYLIST:-$HOME/.config/flow/publish-denylist} yet; add your private words there (one regex per line)"
