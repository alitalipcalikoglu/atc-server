#!/usr/bin/env bash
# Build the release archive for HEAD (a local look) and, with --publish, tag the version: the release
# workflow (.github/workflows/release.yml) builds the archive on GitHub, signs it with the key only
# GitHub holds and publishes it with its SHA-256 and signature; this waits until it is there.
#   scripts/release.sh            # writes dist/atc-server-<version>.tar.gz and its .sha256
#   scripts/release.sh --publish  # also: git tag v<version>, push it, wait for the signed release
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
[ -n "$notes" ] || { echo "the CHANGELOG.md section of $version is empty" >&2; exit 1; }
git push origin "$tag"
echo "tag $tag pushed; the release workflow waits for its CI run, then publishes the signed release"
for _ in $(seq 1 600); do
	if gh release view "$tag" --json assets -q '.assets[].name' 2>/dev/null | grep -q "^$name.sig\$"; then
		gh release view "$tag" --json url -q .url
		exit 0
	fi
	sleep 10
done
echo "the release workflow did not publish $tag within 100 minutes: gh run list --workflow release.yml" >&2
exit 1
