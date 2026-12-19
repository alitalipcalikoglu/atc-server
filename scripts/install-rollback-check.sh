#!/usr/bin/env bash
# Installs two broken releases over a working installation and checks that the live panel survives
# both (CI and by hand on a test machine, never on a server in use):
#   1. one that does not even start: refused by the trial start, the release in use never changes;
#   2. one that passes the trial start but fails once live: switched back, the old version answers.
#   sudo bash scripts/install-rollback-check.sh [source dir]
set -euo pipefail
SRC="$(cd "${1:-$(dirname "$0")/..}" && pwd)"
APP_DIR=/opt/atc-server
port="$(sed -n 's/^PORT=//p' /etc/atc-server/panel.env | head -1)"
port="${port:-3900}"
health() { curl -fsS -m 3 "http://127.0.0.1:$port/api/health" 2>/dev/null || true; }
before="$(readlink -f "$APP_DIR/current")"
version="$(node -p "require('$before/package.json').version")"
health | grep -q "\"version\":\"$version\"" || { echo "the panel in use does not answer as $version" >&2; exit 1; }
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# a copy of the source that installs as version 99.0.0-<case>, with the health answer broken
broken() { # broken <case> <condition under which /api/health fails>
	local dir="$work/$1"
	rsync -a --exclude node_modules --exclude .runtime --exclude .svelte-kit --exclude build --exclude build-agent \
		--exclude test-results --exclude playwright-report --exclude .git "$SRC/" "$dir/"
	node -e 'const f=process.argv[1];const p=JSON.parse(require("fs").readFileSync(f));p.version="99.0.0-"+process.argv[2];require("fs").writeFileSync(f,JSON.stringify(p,null,"\t"))' "$dir/package.json" "$1"
	node -e '
		const f = process.argv[1], cond = process.argv[2];
		const fs = require("fs");
		const s = fs.readFileSync(f, "utf8").replace("export const GET: RequestHandler = () => {",
			"export const GET: RequestHandler = () => {\n\tif (" + cond + ") return json({ ok: false }, { status: 503 });");
		fs.writeFileSync(f, s);' "$dir/src/routes/api/health/+server.ts" "$2"
	printf '%s\n' "$dir"
}
expect_kept() { # expect_kept <case>
	local now; now="$(readlink -f "$APP_DIR/current")"
	[ "$now" = "$before" ] || { echo "$1: the release in use changed to $now" >&2; exit 1; }
	for _ in $(seq 1 30); do health | grep -q "\"version\":\"$version\"" && return 0; sleep 2; done
	echo "$1: the panel does not answer as $version" >&2; exit 1
}

echo "== 1. a release that does not start"
dir="$(broken nostart 'true')"
if bash "$dir/install.sh" --from "$dir" --yes >"$work/1.log" 2>&1; then
	echo "1: the installer accepted a release that does not start" >&2; tail -20 "$work/1.log" >&2; exit 1
fi
grep -q "ön denemede açılmadı" "$work/1.log" || { echo "1: not refused by the trial start" >&2; tail -20 "$work/1.log" >&2; exit 1; }
expect_kept 1

echo "== 2. a release that fails only once live"
dir="$(broken live "process.env.ATC_PREFLIGHT !== '1'")"
if bash "$dir/install.sh" --from "$dir" --yes >"$work/2.log" 2>&1; then
	echo "2: the installer accepted a release that does not answer" >&2; tail -20 "$work/2.log" >&2; exit 1
fi
grep -q "sürümüne dönüldü" "$work/2.log" || { echo "2: not switched back" >&2; tail -30 "$work/2.log" >&2; exit 1; }
expect_kept 2
# the failed release stays on disk for a look, never as the current one
echo "INSTALL ROLLBACK CHECK: ok"
