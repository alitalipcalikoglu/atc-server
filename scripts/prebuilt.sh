#!/usr/bin/env bash
# Builds the release for servers of one processor, so that they do not build it themselves:
#   scripts/prebuilt.sh <out dir>   writes atc-server-<version>-linux-<x64|arm64>.tgz and its checksum
# It is the source of the release with its packages and its build inside: install.sh takes it as it
# is, or builds from the source in it where it does not run (another Node, another C library).
# Needs Docker, and Node of the version install.sh names. The build runs in the oldest system the
# panel supports: a module with a part in C works with the C library it was made with and newer ones.
# (The ending is .tgz and .sha256sum: panels up to 1.93.0 take the first .tar.gz of a release for its
# archive, and those up to 1.31.0 the first .sha256 for its checksum.)
set -euo pipefail
cd "$(dirname "$0")/.."
out=$(mkdir -p "$1" && cd "$1" && pwd)
version=$(node -p "require('./package.json').version")
arch=$(node -p process.arch)
wanted=$(sed -n 's/^NODE_VERSION="${ATC_NODE_VERSION:-\(v[0-9.]*\)}"$/\1/p' install.sh)
[ "$(node -v)" = "$wanted" ] || { echo "Node $wanted is needed, this is $(node -v)" >&2; exit 1; }
name="atc-server-$version-linux-$arch.tgz"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/src"
git archive HEAD | tar -xf - -C "$work/src"
# the same steps as build_release in install.sh (release-publish.test.mjs holds the two together)
steps='npm ci --ignore-scripts --no-audit --no-fund --loglevel=error && npm_config_nodedir="$(dirname "$(dirname "$(readlink -f "$(command -v node)")")")" npm rebuild argon2 node-pty --loglevel=error && npm run build --silent && npm prune --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error && for f in node_modules/{node-pty,better-sqlite3}/{deps,third_party,prebuilds/*}; do case "${f##*/}" in linux-*) ;; *) rm -rf "$f" ;; esac; done'
docker run --rm -v "$work/src:/src" -v "$(dirname "$(dirname "$(readlink -f "$(command -v node)")")"):/node:ro" \
	-e STEPS="$steps" -e OWNER="$(id -u):$(id -g)" -w /src ubuntu:22.04 bash -euc '
	export PATH="/node/bin:$PATH" HOME=/tmp DEBIAN_FRONTEND=noninteractive
	apt-get update -qq && apt-get install -y -qq --no-install-recommends python3 make g++ git ca-certificates >/dev/null
	bash -euc "$STEPS"
	node -e "require(\"argon2\"); require(\"node-pty\"); new (require(\"better-sqlite3\"))(\":memory:\")"
	chown -R "$OWNER" /src'
# what it was built for; install.sh takes the build only where all three are its own
printf '%s %s %s\n' "$version" "$wanted" "$arch" > "$work/src/.prebuilt"
tar -C "$work" --sort=name --owner=0 --group=0 --numeric-owner --transform "s,^src,atc-server-$version," -czf "$out/$name" src
(cd "$out" && sha256sum "$name" > "$name.sha256sum")
echo "built $out/$name ($(du -h "$out/$name" | cut -f1))"
