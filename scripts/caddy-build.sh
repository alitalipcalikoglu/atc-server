#!/usr/bin/env bash
# Builds the Caddy with the request limit and the web application firewall (caddy/) for both
# architectures and compares it with the sums in src/lib/shared/caddy-filter.ts. The Go toolchain is
# the one caddy/go.mod names; the same source gives the same bytes on every machine.
# Usage: caddy-build.sh <folder for the files>
set -euo pipefail
out=$(mkdir -p "${1:?folder for the files}" && cd "$1" && pwd)
root=$(cd "$(dirname "$0")/.." && pwd)
sums="$root/src/lib/shared/caddy-filter.ts"
version=$(sed -n "s/^\tversion: '\(.*\)',$/\1/p" "$sums")
cd "$root/caddy"
# nothing but what go.sum lists
export GOFLAGS=-mod=readonly CGO_ENABLED=0 GOOS=linux
bad=0
for arch in amd64 arm64; do
	file="$out/atc-caddy-$version-linux-$arch"
	GOARCH=$arch go build -trimpath -buildvcs=false -ldflags='-s -w' -o "$file" .
	sum=$( (sha256sum "$file" 2>/dev/null || shasum -a 256 "$file") | cut -d' ' -f1)
	if grep -q "$arch: '$sum'" "$sums"; then echo "$arch: $sum"
	else echo "$arch: $sum is not the sum in caddy-filter.ts"; bad=1; fi
done
# the licences of everything in it, for whoever receives the files
go list -deps -f '{{with .Module}}{{.Path}} {{.Version}} {{.Dir}}{{end}}' . | sort -u | while read -r path v dir; do
	[ -n "$dir" ] || continue
	find "$dir" -maxdepth 1 -type f \( -iname 'licen[cs]e*' -o -iname 'copying*' -o -iname 'notice*' \) | sort |
		while read -r text; do printf '==== %s %s: %s\n\n' "$path" "$v" "$(basename "$text")"; cat "$text"; printf '\n\n'; done
done >"$out/atc-caddy-$version-licenses.txt"
# and the list of the modules, in the form the panel's own packages are listed in
go list -deps -f '{{with .Module}}{{.Path}} {{.Version}}{{end}}' . | sort -u |
	node "$root/scripts/go-sbom.mjs" "atc-caddy" "$version" "$(go env GOVERSION)" \
		>"$out/atc-caddy-$version-sbom.cdx.json"
exit $bad
