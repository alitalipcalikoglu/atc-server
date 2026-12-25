#!/usr/bin/env bash
# Writes into the notes of a release how its long tests ended (the five operating systems, an hour of
# the heavy mix in 1 GB, the real tests on arm64). They take longer than a release waits, so the release says "running" until
# then. Only the notes change, never a file of the release.
# Usage: long-tests-outcome.sh <tag> <systems result> <memory result> <real tests result> <run url>   (gh with a token)
set -euo pipefail
tag=$1 systems=$2 memory=$3 real=$4 run=$5
say() { case "$1" in success) echo "geçti" ;; running) echo "sürüyor" ;; *) echo "**başarısız**" ;; esac; }
line="Uzun testler: beş işletim sisteminde kurulum $(say "$systems"), 1 GB bellekle bir saat yük $(say "$memory"), arm64 üzerinde gerçek testler $(say "$real") ([ayrıntı]($run))"
for _ in $(seq 60); do
	if notes=$(gh release view "$tag" --json body -q .body 2>/dev/null); then
		{ printf '%s\n' "$notes" | grep -v '^Uzun testler: ' || true; echo "$line"; } > "${RUNNER_TEMP:-/tmp}/notes.md"
		gh release edit "$tag" --notes-file "${RUNNER_TEMP:-/tmp}/notes.md" >/dev/null
		echo "$line"; exit 0
	fi
	sleep 60
done
echo "$tag has no release"; exit 1
