# Throw-away systems for the scripts that need a real server (run.sh, ../screenshots/run.sh).
docker=docker; [ "$(id -u)" = 0 ] || docker="sudo docker"
os_here=$(dirname "$(readlink -f "${BASH_SOURCE[0]}")"); repo=$(readlink -f "$os_here/../..")
node=/opt/atc-server/runtime/node/bin/node
booted() { for _ in $(seq 60); do $docker exec "$1" systemctl is-system-running 2>/dev/null | grep -qE 'running|degraded' && break; sleep 1; done; }

# The systems keep their files on this machine's disk, where an account may have a disk quota: an
# account made inside with the same number fills that quota, and what it does fails for a reason
# that is not its own. Prints the number below the lowest such account, if there is one.
quota_floor() {
	local low
	low=$(sudo -n repquota -un / 2>/dev/null | awk '$1 ~ /^#[0-9]+$/ && ($4 + 0 > 0 || $5 + 0 > 0) {
		id = substr($1, 2) + 0; if (id >= 200 && id < 1000 && (low == "" || id < low)) low = id } END { print low }')
	[ -z "$low" ] || echo $((low - 1))
}

# start_system <image> <name> <hostname>: a fresh system with this checkout in /src
start_system() {
	$docker build -q --build-arg BASE="$1" -t "$2" "$os_here" >/dev/null || { echo "FAIL image"; return 1; }
	$docker rm -fv "$2" >/dev/null 2>&1
	# a cgroup and network of its own: systemd, Docker and the firewall inside touch nothing of the host.
	# The host's resolver may leave IPv6 questions unanswered (5 s each without the host's own cache):
	# builds that fetch with a 2 s limit (web fonts) then fail inside, so a question waits 1 s.
	$docker run -d --name "$2" --hostname "$3" --cgroupns=private --dns-option timeout:1 \
		--security-opt writable-cgroups=true --security-opt seccomp=unconfined --security-opt apparmor=unconfined \
		--security-opt systempaths=unconfined -v /var/lib/docker -v /var/lib/containerd \
		--cap-add SYS_ADMIN --cap-add NET_ADMIN --cap-add SYS_PTRACE --tmpfs /run --tmpfs /run/lock \
		"$2" >/dev/null || { echo "FAIL container"; return 1; }
	booted "$2"
	# system accounts inside (the panel's, one for every app) get numbers below the quotas of here
	local top; top=$(quota_floor)
	[ -z "$top" ] || $docker exec "$2" sh -c "sed -i -E '/^#?[[:space:]]*SYS_[UG]ID_MAX/d' /etc/login.defs \
		&& printf 'SYS_UID_MAX %s\nSYS_GID_MAX %s\n' $top $top >> /etc/login.defs"
	$docker exec "$2" mkdir -p /src
	git -C "$repo" ls-files -z | tar -C "$repo" --null -T - -cf - | $docker cp - "$2:/src" >/dev/null
}
