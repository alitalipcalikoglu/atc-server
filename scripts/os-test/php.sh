#!/usr/bin/env bash
# Every version of PHP the panel offers, on one clean system: installed, a Composer project and
# WordPress deployed, brought back from a backup, and removed (e2e-real/php-app.real.spec.ts).
# Usage: sudo bash scripts/os-test/php.sh debian:13 [8.5 8.4 …]   (default: every version; needs Docker)
#        SPECS=e2e-real/app-isolation.real.spec.ts … runs another real test there instead, once.
set -uo pipefail
. "$(dirname "$(readlink -f "$0")")/system.sh"
logs=${ATC_OS_TEST_LOGS:-$(mktemp -d)}; mkdir -p "$logs"
base=${1:?a system, e.g. debian:13}; shift
[ $# -gt 0 ] || read -ra versions <<<"$(grep -oE "version: '[0-9.]+'" "$repo/src/lib/shared/php.ts" | tr -dc "0-9.\n" | tr '\n' ' ')"
[ $# -eq 0 ] || versions=("$@")
[ -z "${SPECS:-}" ] || versions=(-)
name="atc-php-test-$(tr ':.' '--' <<<"$base")"; bad=0
# (the installed agent sweeps the notes of unfinished uploads: the agent of the tests has its own)
inside() { $docker exec -e ATC_UPLOAD_NOTES=/var/cache/atc-test-uploads -e ATC_REAL_REQUIRED=1 -e ATC_THROWAWAY=1 "${@:2}" "$name" bash -c "export PATH=/opt/atc-server/runtime/node/bin:\$PATH; cd /src && $1"; }

echo "== $base"
start_system "$base" "$name" "$name" || exit 1
if ! inside './install.sh --from /src --yes' >"$logs/$name.log" 2>&1; then
	echo "FAIL install (log: $logs/$name.log)"; tail -15 "$logs/$name.log"; exit 1
fi
inside 'npm ci --no-audit --no-fund && npx @inlang/paraglide-js compile --project ./project.inlang --outdir ./src/lib/paraglide' >"$logs/$name.npm.log" 2>&1 \
	|| { echo "FAIL npm ci"; tail -15 "$logs/$name.npm.log"; exit 1; }
# WordPress has its database in a container; installed as the panel does
inside "node --input-type=module -e \"import { call } from './scripts/os-test/agent.mjs'; await call('docker.install'); process.exit(0)\"" >"$logs/$name.docker.log" 2>&1 \
	|| { echo "FAIL Docker"; tail -15 "$logs/$name.docker.log"; exit 1; }
for v in "${versions[@]}"; do
	log="$logs/$name-$v.log"
	if inside "npx vitest run --config vitest.real.config.ts ${SPECS:-e2e-real/php-app.real.spec.ts}" -e "ATC_PHP_VERSION=${v#-}" >"$log" 2>&1; then
		echo "OK   $base $v ($(grep -aoE 'Tests .*' "$log" | sed 's/\x1b\[[0-9;]*m//g' | tail -1))"
	else
		echo "FAIL $base $v"; tail -80 "$log"; bad=1
	fi
done
[ $bad = 0 ] && $docker rm -fv "$name" >/dev/null || { $docker stop "$name" >/dev/null; echo "kept for a look: $name"; }
exit $bad
