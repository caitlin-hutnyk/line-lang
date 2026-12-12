#!/bin/sh
# Run by the git hooks ./setup installs: post-merge (git pull), post-checkout (a branch switch), post-rewrite (git pull --rebase).
# Hands over to tool/setup/setup.js --after-pull, which redoes only what changed (packages, the engine, the editor extension).
# Never fails the git command.
HOOK="$1"; shift
case "$HOOK" in
  post-checkout) [ "$3" = 1 ] && [ "$1" != "$2" ] || exit 0 ;;   # branch switches, not file checkouts
  post-rewrite) [ "$1" = rebase ] || exit 0 ;;
esac
ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || exit 0
[ -f "$ROOT/.git" ] && exit 0   # a linked worktree (agents' scratch checkouts) builds on its own
for n in "$ROOT/tools/node/bin/node" "$ROOT/tools/node/node.exe" "$ROOT/tools/node/bin/node.exe"; do
  if [ -f "$n" ]; then
    "$n" "$ROOT/tool/setup/setup.js" --after-pull || echo "setup: updating after the pull failed; run ./setup" >&2
    exit 0
  fi
done
exit 0
