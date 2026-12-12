#!/bin/bash
# Release: fast-forward main to qa's newest commit once that commit's checks have passed on qa. No pull request and
# no merge commit, so main is the exact commit qa tested and main's push only builds the installers (desktop.yml).
# main's protection requires the same three checks on the commit, so an untested one is refused.
# Usage: scripts/release.sh [commit]   (default: the tip of origin/qa)
set -euo pipefail
git fetch -q origin qa main
sha=$(git rev-parse "${1:-origin/qa}")
git merge-base --is-ancestor origin/main "$sha" || { echo "main is not behind $sha: a release only fast-forwards" >&2; exit 1; }
repo=$(gh repo view --json nameWithOwner -q .nameWithOwner)
checks=$(gh api "repos/$repo/commits/$sha/check-runs?per_page=100" \
  -q '[.check_runs[] | select(.name | test("^check \\(")) | "\(.name)=\(.conclusion // .status)"] | sort | join(" ")')
echo "$sha: $checks"
for os in ubuntu-latest windows-latest macos-latest; do
  [[ " $checks " == *" check ($os)=success "* ]] || { echo "check ($os) has not passed on $sha yet" >&2; exit 1; }
done
git push origin "$sha:refs/heads/main"
echo "main is now $sha; the installers build from it (Desktop installers)."
