#!/usr/bin/env bash
# Writes install/node-release-keys.gpg and install/node-release-keys.txt: the keys Node's release
# team signs the list of sums of a release with (SHASUMS256.txt.sig). The agent takes that list only
# with such a signature before it installs a Node version for an app (agent/src/node-signature.ts).
# Two places name the keys and both have to name the same ones: the list of nodejs/release-keys and
# the README of nodejs/node. What other people signed on a key is left out; subkeys stay, expired
# ones too: old releases are signed with them.
#   scripts/node-release-keys.sh          # writes both files
#   scripts/node-release-keys.sh --check  # says whether the keys named there are the ones here
set -euo pipefail
cd "$(dirname "$0")/.."
KEYS=https://raw.githubusercontent.com/nodejs/release-keys/main
README=https://raw.githubusercontent.com/nodejs/node/main/README.md
OUT=install/node-release-keys
CHECK=0
case "${1:-}" in
	'') ;;
	--check) CHECK=1 ;;
	*) echo "usage: $0 [--check]" >&2; exit 2 ;;
esac

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
get() { curl -fsSL --proto '=https' --max-time 60 -o "$2" "$1"; }

get "$KEYS/keys.list" "$tmp/list"
get "$README" "$tmp/readme"
grep -E '^[0-9A-F]{40}$' "$tmp/list" | sort -u > "$tmp/listed"
grep -oE '`[0-9A-F]{40}`' "$tmp/readme" | tr -d '`' | sort -u > "$tmp/in-readme"
[ -s "$tmp/listed" ] || { echo "the list of keys is empty" >&2; exit 1; }
if ! cmp -s "$tmp/listed" "$tmp/in-readme"; then
	echo "nodejs/release-keys and the README of nodejs/node name different keys:" >&2
	diff "$tmp/listed" "$tmp/in-readme" >&2 || true
	exit 1
fi

if [ "$CHECK" = 1 ]; then
	grep -oE '^[0-9A-F]{40}' "$OUT.txt" | sort -u > "$tmp/here"
	if cmp -s "$tmp/listed" "$tmp/here"; then
		echo "the keys here are the ones Node names ($(wc -l < "$tmp/here"))"
		exit 0
	fi
	echo "Node names other keys than the ones here (< there, > here); run $0:" >&2
	diff "$tmp/listed" "$tmp/here" >&2 || true
	exit 1
fi

export GNUPGHOME="$tmp/home"
mkdir -m 700 "$GNUPGHOME"
while read -r fpr; do
	get "$KEYS/keys/$fpr.asc" "$tmp/$fpr.asc"
	gpg --batch --quiet --import-options import-minimal --import "$tmp/$fpr.asc"
done < "$tmp/listed"
colons() { gpg --batch --with-colons --list-keys; }
colons | awk -F: '$1 == "pub" { p = 1 } $1 == "fpr" && p { print $10; p = 0 }' | sort -u > "$tmp/imported"
cmp -s "$tmp/listed" "$tmp/imported" || {
	echo "a key file holds another key than its name says:" >&2
	diff "$tmp/listed" "$tmp/imported" >&2 || true
	exit 1
}
gpg --batch --export > "$OUT.gpg"
{
	echo "# The keys of Node's release team, as nodejs/release-keys and the README of nodejs/node name"
	echo "# them. Written by scripts/node-release-keys.sh; node-release-keys.gpg holds exactly these."
	echo "# sha256 $(sha256sum "$OUT.gpg" | cut -d' ' -f1)"
	# one line a key: its fingerprint and the name on it (no address)
	colons | awk -F: '
		$1 == "pub" { p = 1; next }
		$1 == "fpr" && p { fpr = $10; p = 0; next }
		$1 == "uid" && fpr != "" { name = $10; sub(/ *<[^>]*>.*$/, "", name); gsub(/\\x3a/, ":", name); print fpr "  " name; fpr = "" }
	' | sort
} > "$OUT.txt"
echo "wrote $OUT.gpg ($(wc -c < "$OUT.gpg") bytes) and $OUT.txt ($(grep -c '^[0-9A-F]' "$OUT.txt") keys)"
