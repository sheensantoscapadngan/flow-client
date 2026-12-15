#!/bin/sh
# Links flow onto PATH and its skills into Claude Code and Codex. Safe to rerun: `flow update` runs it after
# every pull, so it also removes links to skills this checkout no longer has. It never touches a skill folder
# that is not a link into this checkout.
set -eu
ROOT="$(cd "$(dirname "$0")" && pwd)"
for dest in "$HOME/.claude/skills" "$HOME/.codex/skills"; do
  mkdir -p "$dest"
  for skill in "$ROOT"/skills/*/; do
    name="$(basename "$skill")"
    target="$dest/$name"
    if [ -e "$target" ] && [ ! -L "$target" ]; then
      echo "skip $target: exists and is not a symlink" >&2
      continue
    fi
    ln -sfn "${skill%/}" "$target"
  done
  for link in "$dest"/*; do
    [ -L "$link" ] || continue
    case "$(readlink "$link")" in
      "$ROOT"/skills/*) [ -e "$link" ] || { rm "$link"; echo "removed $link (no longer in flow)"; } ;;
    esac
  done
done
mkdir -p "$HOME/bin"
ln -sfn "$ROOT/bin/flow" "$HOME/bin/flow"
echo "Installed. Skills: $(ls "$ROOT/skills" | tr '\n' ' ')"
echo "flow -> $(command -v flow || echo "$HOME/bin/flow (add ~/bin to PATH)")"
