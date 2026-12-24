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

# What a run that was killed left behind (the caller holds the lock of installations and updates, so
# none of these belongs to a run in progress; a download is its update's to clear): half-made
# releases, trial folders, token files, a Node that was being unpacked.
if [ -e "$app_dir/.build-swap" ]; then
	swapoff "$app_dir/.build-swap" 2>/dev/null || true
	rm -f "$app_dir/.build-swap"
fi
rm -rf "$app_dir"/releases/.staging.* "$app_dir"/releases/.token.* "$app_dir"/.preflight.* \
	"$app_dir"/runtime/.node.* "$app_dir/runtime/node.new" "$app_dir/current.new" 2>/dev/null || true

# Node folders nothing uses any more: not the one the link names, not the one a release that is
# kept was built with, not one a process still runs from. They were never removed, 200 MB each.
# Only when every kept release says which Node it was built with: one from before that may need any.
node_dirs=("$(readlink -f "$app_dir/runtime/node" 2>/dev/null || true)")
all_named=1
for dir in "$app_dir"/releases/*/; do
	[ -d "$dir" ] || continue
	named="$(head -1 "$dir.node-dir" 2>/dev/null || true)"
	if [ -n "$named" ]; then node_dirs+=("$named"); else all_named=0; fi
done
if [ "$all_named" = 1 ]; then
	for dir in "$app_dir"/runtime/node-*/; do
		[ -d "$dir" ] || continue
		dir="${dir%/}"
		for p in "${node_dirs[@]}"; do [ "$dir" = "$p" ] && continue 2; done
		# (a process started from it: its program file is inside the folder)
		if find /proc -maxdepth 2 -name exe -lname "$dir/*" 2>/dev/null | grep -q .; then continue; fi
		rm -rf "$dir"
	done
fi
