#!/usr/bin/env bash
# Installs the browsers named (chromium, webkit) and the packages they need on a machine of CI.
# A download that stands still is broken off and tried again: one held a run for 25 minutes.
# Breaking it off ends Playwright and not the apt-get that root runs for it, which keeps the lock of
# the package database: every later try failed at once on that. It is ended too before the next one.
set -uo pipefail

# a mirror that says nothing is given up long before the whole try is
printf 'Acquire::http::Timeout "20";\nAcquire::https::Timeout "20";\nAcquire::Retries "3";\n' |
	sudo tee /etc/apt/apt.conf.d/90atc-ci >/dev/null

for _ in 1 2 3; do
	timeout -k 10 240 npx playwright install --with-deps "$@" && exit 0
	sudo pkill -x apt-get
	for _ in $(seq 20); do
		pgrep -x 'apt-get|dpkg' >/dev/null || break
		sleep 1
	done
	sudo pkill -KILL -x 'apt-get|dpkg'
	sudo dpkg --configure -a
done
exit 1
