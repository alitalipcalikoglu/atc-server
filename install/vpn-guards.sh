#!/bin/sh
# Left on a server ATC Server was taken off (install/uninstall.sh), together with the rules beside it
# (v4, v6): the ports that were open to VPN devices only stay closed on the path of Docker. What a
# container publishes passes the firewall (ufw) by, the rules that close it there do not outlive a
# restart of the server, and the panel that set them again is gone. To take this away as well:
#   systemctl disable --now atc-vpn-guards
#   rm -r /etc/atc-vpn-guards /etc/systemd/system/atc-vpn-guards.service
set -eu
dir=$(dirname "$0")

guard() { # guard <iptables|ip6tables> <rules>
	[ -s "$2" ] || return 0
	command -v "$1" >/dev/null 2>&1 || return 0
	command -v "$1-restore" >/dev/null 2>&1 || return 0
	# this runs before Docker starts: the chain is not there yet then, and Docker takes one that
	# is there as it finds it
	"$1" -w 10 -S DOCKER-USER >/dev/null 2>&1 || "$1" -w 10 -N DOCKER-USER
	{
		echo '*filter'
		# the ones that stand already go in the same step, so none stands twice
		"$1" -w 10 -S DOCKER-USER | grep -e '--comment atc-vpn' | sed 's/^-A /-D /' || true
		cat "$2"
		echo COMMIT
	} | "$1-restore" -w 10 --noflush
}

guard iptables "$dir/v4"
guard ip6tables "$dir/v6"
