#!/usr/bin/env bash
# Installs this checkout on clean systems, runs everything that differs between them and then the
# features of the panel for real, and looks at them again after a restart of the system.
# Usage: npm run test:os [-- debian:13 ubuntu:24.04]   (default: every supported version; needs Docker and root)
set -uo pipefail
here=$(dirname "$(readlink -f "$0")"); repo=$(readlink -f "$here/../.."); logs=$(mktemp -d)
[ $# -gt 0 ] || set -- ubuntu:22.04 ubuntu:24.04 ubuntu:26.04 debian:12 debian:13
booted() { for _ in $(seq 60); do $docker exec "$name" systemctl is-system-running 2>/dev/null | grep -qE 'running|degraded' && break; sleep 1; done; }
docker=docker; [ "$(id -u)" = 0 ] || docker="sudo docker"
node=/opt/atc-server/runtime/node/bin/node; bad=0

for base in "$@"; do
	name="atc-os-test-$(tr ':.' '--' <<<"$base")"; failed=""
	echo "== $base"
	$docker build -q --build-arg BASE="$base" -t "$name" "$here" >/dev/null || { echo "FAIL image"; bad=1; continue; }
	$docker rm -fv "$name" >/dev/null 2>&1
	# a cgroup and network of its own: systemd, Docker and the firewall inside touch nothing of the host
	$docker run -d --name "$name" --hostname "$name" --cgroupns=private \
		--security-opt writable-cgroups=true --security-opt seccomp=unconfined --security-opt apparmor=unconfined \
		--security-opt systempaths=unconfined -v /var/lib/docker -v /var/lib/containerd \
		--cap-add SYS_ADMIN --cap-add NET_ADMIN --cap-add SYS_PTRACE --tmpfs /run --tmpfs /run/lock \
		"$name" >/dev/null || { echo "FAIL container"; bad=1; continue; }
	booted
	$docker exec "$name" mkdir -p /src
	git -C "$repo" ls-files -z | tar -C "$repo" --null -T - -cf - | $docker cp - "$name:/src" >/dev/null
	if $docker exec "$name" bash -c 'cd /src && ./install.sh --from /src --yes' >"$logs/$name.log" 2>&1; then
		echo "OK   install"
		$docker exec "$name" $node /src/scripts/os-test/exercise.mjs || failed=1
		$docker exec "$name" $node /src/scripts/os-test/features.mjs before || failed=1
		$docker restart "$name" >/dev/null; booted
		$docker exec "$name" $node /src/scripts/os-test/features.mjs after || failed=1
		$docker exec "$name" $node /opt/atc-server/current/build-agent/agent.mjs --check-os | grep -v '^OK' && failed=1
	else
		echo "FAIL install (log: $logs/$name.log)"; tail -15 "$logs/$name.log"; failed=1
	fi
	if [ -n "$failed" ]; then bad=1; $docker stop "$name" >/dev/null; echo "kept for a look: $name"
	else $docker rm -fv "$name" >/dev/null; fi
done
exit $bad
