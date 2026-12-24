#!/usr/bin/env bash
# Starts Pebble (Let's Encrypt's test CA) and its DNS test server in Docker for the ACME test:
#   scripts/pebble.sh && ATC_PEBBLE_URL=https://127.0.0.1:14000/dir npx vitest run src/lib/server/dns/acme.pebble.spec.ts
#   scripts/pebble.sh stop
set -euo pipefail
NET=atc-pebble-net
# pinned by digest (2026-12-25): the test runs in CI, where `latest` would be code nobody chose
PEBBLE=ghcr.io/letsencrypt/pebble@sha256:0c81f05db371f436c97fb894bd6d2ab8fc9c8e2ce40f8bef8a8e15941bcd75ef
CHALLTEST=ghcr.io/letsencrypt/pebble-challtestsrv@sha256:0152c8cb506e2ecba2900ed47d23932e27e3e6575a7d2c8ef93c7719ee3dea4c
docker rm -f atc-pebble atc-challtest >/dev/null 2>&1 || true
if [ "${1:-}" = stop ]; then docker network rm "$NET" >/dev/null 2>&1 || true; exit 0; fi
docker network create "$NET" >/dev/null 2>&1 || true
docker run -d --name atc-challtest --network "$NET" -p 127.0.0.1:8055:8055 \
	"$CHALLTEST" -defaultIPv6 "" -defaultIPv4 127.0.0.1 >/dev/null
dns="$(docker inspect -f "{{(index .NetworkSettings.Networks \"$NET\").IPAddress}}" atc-challtest)"
docker run -d --name atc-pebble --network "$NET" -e PEBBLE_VA_NOSLEEP=1 -p 127.0.0.1:14000:14000 \
	"$PEBBLE" -dnsserver "$dns:8053" >/dev/null
for _ in $(seq 1 30); do
	curl -ksf https://127.0.0.1:14000/dir >/dev/null && { echo "pebble ready"; exit 0; }
	sleep 1
done
echo "pebble did not start" >&2; exit 1
