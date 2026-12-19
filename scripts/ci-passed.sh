#!/usr/bin/env bash
# Waits for the CI workflow's run of a commit on main and succeeds only when every job of it passed.
# The release workflow signs nothing else. Usage: ci-passed.sh <sha> [minutes to wait, default 90]
set -euo pipefail
sha=${1:?commit}
minutes=${2:-90}
repo=${GITHUB_REPOSITORY:-$(gh repo view --json nameWithOwner -q .nameWithOwner)}
deadline=$(($(date +%s) + minutes * 60))
while :; do
	# the run started by the push to main, the newest first (a rerun replaces its result)
	run=$(gh run list --repo "$repo" --workflow ci.yml --commit "$sha" --event push --limit 1 \
		--json status,conclusion,databaseId -q '.[0] | "\(.status) \(.conclusion) \(.databaseId)"')
	set -- $run
	status=${1:-none} conclusion=${2:-} id=${3:-}
	if [ "$status" = completed ]; then
		[ "$conclusion" = success ] && { echo "CI run $id of $sha passed"; exit 0; }
		echo "CI run $id of $sha ended $conclusion: not signed"
		exit 1
	fi
	[ "$(date +%s)" -lt "$deadline" ] || { echo "no finished CI run of $sha in $minutes minutes"; exit 1; }
	echo "CI run of $sha: ${status}; waiting"
	sleep 30
done
