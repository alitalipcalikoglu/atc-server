#!/usr/bin/env bash
# What a failed system job leaves for whoever reads it afterwards: the journals of the panel and
# the agent, the panel's own logs, the installer's log and the end of the kernel log. A job that
# failed left nothing but its own output, and a random failure could only be run again
# (audit 2026-12-23). Usage: ci-traces.sh <folder>
out="${1:?folder}"
mkdir -p "$out"
journalctl -u atc-panel -u atc-agent -u caddy --no-pager -n 5000 > "$out/journal.log" 2>&1 || true
systemctl --failed --no-pager > "$out/failed-units.log" 2>&1 || true
dmesg 2>/dev/null | tail -n 300 > "$out/dmesg.log" || true
for path in /var/log/atc-server /var/log/atc-install.log /var/lib/atc-server/update.log; do
	[ -e "$path" ] && cp -r "$path" "$out/" 2>/dev/null
done
# readable by the step that uploads it
chmod -R a+rX "$out" 2>/dev/null || true
exit 0
