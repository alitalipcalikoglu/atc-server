#!/usr/bin/env bash
# Starts Pebble (Let's Encrypt's test CA) and its DNS test server in Docker for the ACME test:
#   scripts/pebble.sh && ATC_PEBBLE_URL=https://127.0.0.1:14000/dir npx vitest run src/lib/server/dns/acme.pebble.spec.ts
#   scripts/pebble.sh stop
set -euo pipefail
NET=atc-pebble-net
docker rm -f atc-pebble atc-challtest >/dev/null 2>&1 || true
if [ "${1:-}" = stop ]; then docker network rm "$NET" >/dev/null 2>&1 || true; exit 0; fi
docker network create "$NET" >/dev/null 2>&1 || true
docker run -d --name atc-challtest --network "$NET" -p 127.0.0.1:8055:8055 \
	ghcr.io/letsencrypt/pebble-challtestsrv:latest -defaultIPv6 "" -defaultIPv4 127.0.0.1 >/dev/null
dns="$(docker inspect -f "{{(index .NetworkSettings.Networks \"$NET\").IPAddress}}" atc-challtest)"
docker run -d --name atc-pebble --network "$NET" -e PEBBLE_VA_NOSLEEP=1 -p 127.0.0.1:14000:14000 \
	ghcr.io/letsencrypt/pebble:latest -dnsserver "$dns:8053" >/dev/null
for _ in $(seq 1 30); do
	curl -ksf https://127.0.0.1:14000/dir >/dev/null && { echo "pebble ready"; exit 0; }
	sleep 1
done
echo "pebble did not start" >&2; exit 1
