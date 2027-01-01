#!/usr/bin/env bash
# Fails when a test run left tests out. The real tests leave themselves out where the agent, Docker
# or restic is missing, so that `npm run test:real` can be started anywhere; in CI everything is
# there, and a test that did not run must not count as one that passed.
# Usage: none-skipped.sh <output of vitest or of node --test>
set -euo pipefail
log=${1:?the output of the run}
# the runner colours its summary where it is told to (CI sets FORCE_COLOR): read it without
plain() { sed -E 's/\x1b\[[0-9;]*[A-Za-z]//g' "$log"; }
plain | grep -qE '^\s*Tests\s+[0-9]+ passed|^(ℹ|#) pass [1-9]' || { echo "no test summary in $log"; exit 1; }
if plain | grep -E '^\s*(Test Files|Tests)\s.*\b(skipped|todo)\b|^(ℹ|#) (skipped|todo) [1-9]'; then
	echo "tests were left out: see the lines marked ↓ above"
	exit 1
fi
echo "no test was left out"
