#!/bin/sh
# Releases the version in .claude-plugin/plugin.json from main: a tag and a GitHub release with its part of CHANGELOG.md.
# Usage: .github/release.sh [--dry-run]   (needs claude, and gh logged in with write access)
set -eu
cd "$(dirname "$0")/.."
fail() { echo "Not released: $1" >&2; exit 1; }

version=$(node -p 'JSON.parse(fs.readFileSync(".claude-plugin/plugin.json")).version')
tag="banto--v$version"
notes=$(awk -v v="$version" '/^## /{on=($2==v); next} on' CHANGELOG.md)
[ -n "$(echo "$notes" | tr -d '[:space:]')" ] || fail "CHANGELOG.md has nothing under $version"

git fetch -q --tags origin main
[ "$(git branch --show-current)" = main ] || fail 'not on main'
[ -z "$(git status --porcelain)" ] || fail 'there are uncommitted changes'
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || fail 'main differs from GitHub'
[ -z "$(git tag -l "$tag")" ] || fail "$tag exists. Raise the version first"
bad=$(gh api "repos/{owner}/{repo}/commits/HEAD/check-runs?per_page=100" --jq '[.check_runs[] | select(.name | startswith("check ")) | select(.conclusion != "success") | .name] | join(", ")')
[ -z "$bad" ] || fail "CI has not passed: $bad"
seen=$(gh api "repos/{owner}/{repo}/commits/HEAD/check-runs?per_page=100" --jq '[.check_runs[] | select(.name | startswith("check "))] | length')
[ "$seen" -ge 3 ] || fail 'CI has not run on this commit'
node --test > /dev/null || fail 'the tests fail on this computer'

if [ "${1:-}" = --dry-run ]; then
  claude plugin tag --dry-run
  printf '\n%s\n' "$notes"
  exit
fi
claude plugin tag --push -m "Banto %s"
echo "$notes" | gh release create "$tag" --verify-tag --title "Banto $version" --notes-file -
