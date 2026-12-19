#!/usr/bin/env bash
# Keeps the newest releases, the one in use, the ones named (the release an update may still switch
# back to) and the one the running pm2 daemon was started from: pm2 loads files of its own release
# every time it starts an app, so without that directory no app can start any more.
# usage: prune-releases.sh <app dir> [how many to keep] [release to keep]...
set -euo pipefail
app_dir=$1
keep=${2:-3}
shift $(($# < 2 ? $# : 2))
protected=("$(cat "$app_dir/pm2-release" 2>/dev/null || true)" "$(readlink -f "$app_dir/current" 2>/dev/null || true)")
for p in "$@"; do protected+=("$(readlink -f "$p" 2>/dev/null || echo "$p")"); done
ls -1dt "$app_dir"/releases/*/ 2>/dev/null | tail -n "+$((keep + 1))" | while read -r dir; do
	for p in "${protected[@]}"; do [ -n "$p" ] && [ "${dir%/}" = "$p" ] && continue 2; done
	rm -rf "$dir"
done
