#!/bin/sh
# flow's install.sh, as far as setup can see: ~/bin/flow links to this checkout, and the skills are in place.
set -eu
ROOT="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$HOME/bin"
ln -sfn "$ROOT/bin/flow" "$HOME/bin/flow"
mkdir -p "$HOME/.claude/skills" "$HOME/.codex/skills"
echo "Installed. flow -> $HOME/bin/flow"
