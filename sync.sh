#!/usr/bin/env bash
set -euo pipefail

# Sync the custom-ui branch onto a specific upstream T3 Code release tag.
# Usage: ./sync.sh [upstream-tag]

if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "Error: run this script inside the repository root." >&2
  exit 1
fi

if ! git remote get-url upstream >/dev/null 2>&1; then
  echo "Error: 'upstream' remote not found. Add it with:" >&2
  echo "  git remote add upstream https://github.com/pingdotgg/t3code.git" >&2
  exit 1
fi

if [ -n "$(git status --porcelain)" ]; then
  echo "Error: working tree has uncommitted changes. Commit or stash them before syncing." >&2
  exit 1
fi

echo "Fetching tags from upstream..."
git fetch upstream --tags

TAG="${1:-}"
if [ -z "$TAG" ]; then
  TAG="$(git tag -l 'v*' --sort=-v:refname | head -n 1)"
  if [ -z "$TAG" ]; then
    echo "Error: no upstream v* tags found." >&2
    exit 1
  fi
  echo "No tag provided; selected latest tag: $TAG"
fi

if ! git rev-parse --verify "refs/tags/$TAG" >/dev/null 2>&1; then
  echo "Error: tag '$TAG' does not exist." >&2
  exit 1
fi

CURRENT_BRANCH="$(git rev-parse --abbrev-ref HEAD)"
echo "Rebasing '$CURRENT_BRANCH' onto '$TAG'..."
git rebase "$TAG"

echo "Done. Next steps:"
echo "  1. vp i"
echo "  2. (cd apps/web && vp build)"
echo "  3. In T3 Desktop: View -> Use Custom Frontend... -> select apps/web/dist"
