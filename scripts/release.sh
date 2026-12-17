#!/usr/bin/env bash
# Build the release archive for HEAD and, with --publish, create the GitHub release that install.sh
# and the panel's self-update download.
#   scripts/release.sh            # writes dist/atc-server-<version>.tar.gz and its .sha256
#   scripts/release.sh --publish  # also: git tag v<version>, push it, gh release create with the assets
# The release notes are the CHANGELOG.md section of this version.
set -euo pipefail
cd "$(dirname "$0")/.."
PUBLISH=0
[ "${1:-}" = --publish ] && PUBLISH=1
version=$(node -p "require('./package.json').version")
tag="v$version"
name="atc-server-$version.tar.gz"
mkdir -p dist
git archive --format=tar.gz --prefix="atc-server-$version/" -o "dist/$name" HEAD
(cd dist && sha256sum "$name" > "$name.sha256")
echo "built dist/$name ($(du -h "dist/$name" | cut -f1))"
[ "$PUBLISH" = 1 ] || exit 0
grep -q "^## \[$version\]" CHANGELOG.md || { echo "CHANGELOG.md has no section for $version" >&2; exit 1; }
notes=$(awk -v v="$version" '/^## \[/{p = ($0 ~ "^## \\[" v "\\]")} p' CHANGELOG.md | tail -n +2)
[ -n "$(git status --porcelain)" ] && { echo "working tree is not clean" >&2; exit 1; }
git rev-parse "$tag" >/dev/null 2>&1 || git tag -a "$tag" -m "ATC Server $version"
git push origin "$tag"
gh release create "$tag" "dist/$name" "dist/$name.sha256" --title "ATC Server $version" --notes "$notes"
