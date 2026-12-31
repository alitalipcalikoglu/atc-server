// Installation, update and restore change the release in use or the database: each takes one lock,
// and one started while another runs stops at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const LOCK = '/run/lock/atc-server-admin.lock';

// each took its own or none: an update and a restore could change the database at the same time
test('install.sh, install/update.sh and the scripts take the same lock', () => {
	for (const file of ['install.sh', 'install/update.sh', 'scripts/lib/cli.mjs']) {
		const text = readFileSync(join(root, file), 'utf8');
		assert.ok(text.includes(LOCK), `${file} does not take ${LOCK}`);
		assert.ok(text.includes('ATC_ADMIN_LOCK_HELD'), `${file} does not see a lock held for it`);
	}
});

// regression: `recover new-key` and the setup wrote the configuration with no lock, and an
// update taken back meanwhile put the copy it had made over the new key
test('every script that changes the installation runs under the lock', () => {
	for (const file of ['scripts/restore.mjs', 'scripts/recover.mjs', 'scripts/setup.mjs']) {
		const text = readFileSync(join(root, file), 'utf8');
		assert.match(text, /underAdminLock\(\);/, `${file} takes no lock`);
	}
});

// CI, 2026-12-25: the status said "rolled back" while the updater still removed what it had built,
// under the lock; the update started next was refused as "another one is running"
test('an update tells its end after its files are gone and the lock is free', () => {
	const script = readFileSync(join(root, 'install/update.sh'), 'utf8');
	const cut = (from) => {
		const start = script.indexOf(`\n${from}`) + 1;
		assert.ok(start > 0, `update.sh lacks ${from}`);
		return script.slice(start, script.indexOf('\n}\n', start) + 3);
	};
	const dir = mkdtempSync(join(tmpdir(), 'atc-update-end-'));
	try {
		mkdirSync(join(dir, 'releases/.download.x/node_modules'), { recursive: true });
		const r = spawnSync(
			'bash',
			[
				'-c',
				`set -euo pipefail
APP_DIR="$1" RUN_DIR="$1/run" CHANGING="$1/changing.pid" STATE="$1/state.json" ID=x PREV=p PHASE=build STEPS="" WORK="" KEPT="" TOKEN_FILE=""
${cut('tidy() {')}
${cut('state() {')}
exec 9>"$1/lock"; flock -n 9
# what somebody who waits for the end finds at the moment it is told
mv() { command mv "$@"; echo "$(ls -A "$APP_DIR/releases" | wc -l) $(flock -n "$APP_DIR/lock" echo free || echo held)"; }
state running build
state rolled_back build "went back"`,
				'bash',
				dir
			],
			{ encoding: 'utf8' }
		);
		assert.equal(r.stderr, '');
		assert.deepEqual(r.stdout.trim().split('\n'), ['1 held', '0 free']);
		assert.equal(JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')).status, 'rolled_back');
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
