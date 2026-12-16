#!/usr/bin/env bash
# Keeps the newest releases plus the one the running pm2 daemon was started from: pm2 loads files of
# its own release every time it starts an app, so without that directory no app can start any more.
# usage: prune-releases.sh <app dir> [how many to keep]
set -euo pipefail
app_dir=$1
keep=${2:-3}
in_use=$(cat "$app_dir/pm2-release" 2>/dev/null || true)
ls -1dt "$app_dir"/releases/*/ 2>/dev/null | tail -n "+$((keep + 1))" | while read -r dir; do
	[ "${dir%/}" = "$in_use" ] || rm -rf "$dir"
done
