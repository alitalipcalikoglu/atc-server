#!/usr/bin/env bash
# Installs two broken releases over a working installation and checks that the live panel survives
# both (CI and by hand on a test machine, never on a server in use):
#   1. one that does not even start: refused by the trial start, the release in use never changes;
#   2. one that passes the trial start but fails once live: switched back, the old version answers;
#   3. one whose panel answers but not its deep health (the agent, Caddy): switched back too;
#   4. a good one whose units, configuration or services step fails: switched back, the
#      configuration as it was;
#   5. a good one cut off after the switch like a power loss (no trap runs): the boot-time recovery
#      (atc-update-recover) puts the release, its units and the configuration back.
#   sudo bash scripts/install-rollback-check.sh [source dir]
# ROLLBACK_CASES="1 2 3" runs only those cases (CI runs them on two machines at once).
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
		const head = "export const GET: RequestHandler = async ({ url, getClientAddress }) => {";
		const s = fs.readFileSync(f, "utf8");
		if (!s.includes(head)) throw new Error("the health route changed: " + f);
		fs.writeFileSync(f, s.replace(head, head + "\n\tif (" + cond + ") return json({ ok: false }, { status: 503 });"));
		' "$dir/src/routes/api/health/+server.ts" "$2"
	printf '%s\n' "$dir"
}
want() { [[ " ${ROLLBACK_CASES:-1 2 3 4 5} " == *" $1 "* ]]; }
conf_sum() { find /etc/atc-server -type f -print0 | sort -z | xargs -0 sha256sum; }
conf="$(conf_sum)"
expect_kept() { # expect_kept <case>
	local now; now="$(readlink -f "$APP_DIR/current")"
	[ "$(conf_sum)" = "$conf" ] || { echo "$1: the configuration changed" >&2; exit 1; }
	[ "$now" = "$before" ] || { echo "$1: the release in use changed to $now" >&2; exit 1; }
	[ ! -e /var/lib/atc-server/.update ] || { echo "$1: the update record was left behind" >&2; exit 1; }
	for _ in $(seq 1 30); do health | grep -q "\"version\":\"$version\"" && return 0; sleep 2; done
	echo "$1: the panel does not answer as $version" >&2; exit 1
}

if want 1; then
echo "== 1. a release that does not start"
dir="$(broken nostart 'true')"
if bash "$dir/install.sh" --from "$dir" --yes >"$work/1.log" 2>&1; then
	echo "1: the installer accepted a release that does not start" >&2; tail -20 "$work/1.log" >&2; exit 1
fi
grep -q "ön denemede açılmadı" "$work/1.log" || { echo "1: not refused by the trial start" >&2; tail -20 "$work/1.log" >&2; exit 1; }
expect_kept 1
fi

if want 2; then
echo "== 2. a release that fails only once live"
dir="$(broken live "process.env.ATC_PREFLIGHT !== '1'")"
if bash "$dir/install.sh" --from "$dir" --yes >"$work/2.log" 2>&1; then
	echo "2: the installer accepted a release that does not answer" >&2; tail -20 "$work/2.log" >&2; exit 1
fi
grep -q "sürümüne dönüldü" "$work/2.log" || { echo "2: not switched back" >&2; tail -30 "$work/2.log" >&2; exit 1; }
expect_kept 2
fi

if want 3; then
echo "== 3. a release whose agent or Caddy check fails"
dir="$(broken deep "url.searchParams.get('deep') === '1' && !!getClientAddress()")"
if bash "$dir/install.sh" --from "$dir" --yes >"$work/3.log" 2>&1; then
	echo "3: the installer accepted a release whose deep health fails" >&2; tail -20 "$work/3.log" >&2; exit 1
fi
grep -q "sürümüne dönüldü" "$work/3.log" || { echo "3: not switched back" >&2; tail -30 "$work/3.log" >&2; exit 1; }
expect_kept 3
fi

if want 4 || want 5; then dir="$(broken good 'false')"; fi
want 4 && for step in units config services; do
	echo "== 4. the $step step fails after the switch"
	if ATC_FAIL_AFTER_SWITCH="$step" bash "$dir/install.sh" --from "$dir" --yes >"$work/4-$step.log" 2>&1; then
		echo "4: the installer went on past a failed $step step" >&2; exit 1
	fi
	grep -q "sürümüne dönüldü" "$work/4-$step.log" || { echo "4: not switched back after $step" >&2; tail -30 "$work/4-$step.log" >&2; exit 1; }
	expect_kept "4 ($step)"
done
want 5 && for step in config services; do
	echo "== 5. the run is cut off after the $step step"
	if ATC_CUT_AFTER_SWITCH="$step" bash "$dir/install.sh" --from "$dir" --yes >"$work/5-$step.log" 2>&1; then
		echo "5: the installer was not cut off after $step" >&2; exit 1
	fi
	[ -s /var/lib/atc-server/.update/state ] || { echo "5: no update record after the cut" >&2; exit 1; }
	# what the boot does: the recovery before the services
	/opt/atc-server/bin/atc-update-recover
	systemctl restart atc-agent atc-panel
	systemctl restart caddy
	expect_kept "5 ($step)"
done
# the failed releases stay on disk for a look, never as the current one
echo "INSTALL ROLLBACK CHECK: ok"
