#!/bin/sh
# Makes scripts/check-publish.sh this clone's pre-commit hook. Hooks are local to a clone; rerun after cloning.
set -eu
ROOT="$(git rev-parse --show-toplevel)"
printf '#!/bin/sh\nexec "%s/scripts/check-publish.sh"\n' "$ROOT" > "$ROOT/.git/hooks/pre-commit"
chmod +x "$ROOT/.git/hooks/pre-commit"
echo "pre-commit hook installed: scripts/check-publish.sh"
