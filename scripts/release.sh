#!/usr/bin/env bash
# Build the release archive for HEAD (a local look) and, with --publish, tag the version: the release
# workflow (.github/workflows/release.yml) builds the archive on GitHub, signs it with the key only
# GitHub holds and publishes it and install.sh, each with its SHA-256 and signature; this waits until
# both are there.
#   scripts/release.sh            # writes dist/atc-server-<version>.tar.gz, dist/install.sh and their .sha256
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
git show HEAD:install.sh > dist/install.sh
(cd dist && sha256sum "$name" > "$name.sha256" && sha256sum install.sh > install.sh.sha256sum)
echo "built dist/$name ($(du -h "dist/$name" | cut -f1)) and dist/install.sh"
[ "$PUBLISH" = 1 ] || exit 0
grep -q "^## \[$version\]" CHANGELOG.md || { echo "CHANGELOG.md has no section for $version" >&2; exit 1; }
notes=$(awk -v v="$version" '/^## \[/{p = ($0 ~ "^## \\[" v "\\]")} p' CHANGELOG.md | tail -n +2)
[ -n "$(git status --porcelain)" ] && { echo "working tree is not clean" >&2; exit 1; }
# a security section says what to do about it: six of them did not
if grep -q '^### Güvenlik' <<<"$notes" && ! awk '/^### /{p = /^### Güvenlik/} p' <<<"$notes" | grep -qi 'güncelleyin'; then
	echo "the security section of $version does not tell to update (Güncelleyin)" >&2; exit 1
fi
# who may have a release signed is set on GitHub, and may have been changed there
node scripts/release-guards.mjs || exit 1
# asked before the tag is made: the workflow would refuse it, and the tag would stay without a release
for w in ci.yml webkit.yml; do bash scripts/ci-passed.sh "$(git rev-parse HEAD)" 60 "$w"; done
git rev-parse "$tag" >/dev/null 2>&1 || git tag -a "$tag" -m "ATC Server $version"
[ -n "$notes" ] || { echo "the CHANGELOG.md section of $version is empty" >&2; exit 1; }
git push origin "$tag"
echo "tag $tag pushed; the release workflow waits for its CI run, then publishes the signed release"
# The keys wait behind an approval (the `release` environment of the repository): a tag alone, pushed
# with a stolen token that may only write to the repository, gets nothing signed. The one of the tag
# made above, whose runs were read above, is approved here.
sha=$(git rev-parse HEAD)
approved=0
approve() {
	local run envs
	run=$(gh run list --workflow release.yml --commit "$sha" --branch "$tag" -L 1 --json databaseId -q '.[0].databaseId // empty') || return 0
	[ -n "$run" ] || return 0
	envs=$(gh api "repos/{owner}/{repo}/actions/runs/$run/pending_deployments" -q '[.[].environment.id]') || return 0
	[ "$envs" != '[]' ] || return 0
	jq -n --argjson e "$envs" --arg c "$tag: the tested commit $sha" '{environment_ids: $e, state: "approved", comment: $c}' |
		gh api -X POST "repos/{owner}/{repo}/actions/runs/$run/pending_deployments" --input - >/dev/null || return 0
	approved=1
	echo "run $run of $tag approved"
}
for _ in $(seq 1 600); do
	[ "$approved" = 1 ] || approve
	if gh release view "$tag" --json assets -q '.assets[].name' 2>/dev/null | grep -c -e "^$name.sig\$" -e '^install.sh.sig$' | grep -qx 2; then
		gh release view "$tag" --json url -q .url
		exit 0
	fi
	sleep 10
done
echo "the release workflow did not publish $tag within 100 minutes: gh run list --workflow release.yml" >&2
exit 1
