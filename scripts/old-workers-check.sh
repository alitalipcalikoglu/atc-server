#!/usr/bin/env bash
# Around an update: `before` starts, in the control group of the agent's service, one process with each
# mark a background worker of an earlier release carries, one without a mark (a program somebody left
# in a shell of the panel) and, outside of it, one with a mark. `after`: the agent of the new release
# has ended the workers and nothing else. Root, on a throw-away machine.
set -euo pipefail
dir=/run/atc-old-workers; group=/sys/fs/cgroup/system.slice/atc-agent.service/cgroup.procs
start() { # <name> <in the group> [mark]
	env ${3:+ATC_BACKGROUND_WORKER="$3"} setsid sleep 1800 >/dev/null 2>&1 </dev/null &
	echo $! > "$dir/$1"
	[ "$2" = no ] || echo $! > "$group"
}
case "$1" in
before)
	mkdir -p "$dir"
	start fixed yes 1
	mark=$(cat /run/atc-server/worker-mark 2>/dev/null || true)
	[ -z "$mark" ] || start kept yes "$mark"
	start shell yes
	start elsewhere no 1
	;;
after)
	bad=0
	for f in "$dir"/*; do
		name=$(basename "$f"); pid=$(cat "$f")
		case "$name" in fixed | kept) want=gone ;; *) want=running ;; esac
		for _ in $(seq 30); do
			if kill -0 "$pid" 2>/dev/null; then is=running; else is=gone; fi
			[ "$is" = "$want" ] && [ "$want" = gone ] && break
			sleep 1; [ "$want" = running ] && break
		done
		if [ "$is" = "$want" ]; then echo "OK   $name is $is"; else echo "FAIL $name is $is, not $want"; bad=1; fi
		kill "$pid" 2>/dev/null || true
	done
	rm -rf "$dir"; exit $bad
	;;
esac
