#!/usr/bin/env bash
# Real Docker check of how a rollback starts an old stack (src/lib/server/backup/restore-docker.ts): made and
# started from a file beside the stack's own, with the images its services ran pinned by id, the
# containers run the old image even after the tag has moved on; started from the stack's own file
# (what 1.48.0 did after the create) they run the tag's new image.
#   sudo bash scripts/docker-old-images-check.sh
set -euo pipefail
p="atc-oldimg-check-$$"
tag="atc-oldimg-check:$$"
dir=$(mktemp -d)
cleanup() {
	docker compose -p "$p" --project-directory "$dir" -f "$dir/compose.yaml" down >/dev/null 2>&1 || true
	docker rmi -f "$tag" "$tag-a" "$tag-b" >/dev/null 2>&1 || true
	rm -rf "$dir"
}
trap cleanup EXIT

image() { # <label> -> image id
	printf 'FROM busybox:1.36\nLABEL check=%s\nCMD ["sleep","3600"]\n' "$1" |
		docker build -q -t "$tag-$1" - >/dev/null
	docker image inspect -f '{{.Id}}' "$tag-$1"
}
running() { docker inspect -f '{{.Image}}' "$(docker compose -p "$p" --project-directory "$dir" -f "$dir/$1" ps -q web)"; }

old=$(image a)
new=$(image b)
docker tag "$old" "$tag"
printf 'services:\n  web:\n    image: %s\n' "$tag" > "$dir/compose.yaml"
printf 'services:\n  web:\n    image: %s\n' "$old" > "$dir/.atc-old-images.yaml"
# the tag moves on while the old data waits
docker tag "$new" "$tag"

run() { docker compose -p "$p" --project-directory "$dir" -f "$dir/$1" --progress quiet "${@:2}"; }
run .atc-old-images.yaml create
run .atc-old-images.yaml up -d --remove-orphans
got=$(running .atc-old-images.yaml)
[ "$got" = "$old" ] || { echo "FAIL: pinned file runs $got, not the old $old" >&2; exit 1; }
# the stack's own file afterwards makes them again from the tag: why it is not used here
run compose.yaml up -d --remove-orphans
got=$(running compose.yaml)
[ "$got" = "$new" ] || { echo "FAIL: control: the stack's own file runs $got, not the tag's $new" >&2; exit 1; }
echo "OLD IMAGES: ok"
