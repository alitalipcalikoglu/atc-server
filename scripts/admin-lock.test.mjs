// Installation, update and restore change the release in use or the database: each takes one lock,
// and one started while another runs stops at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

// audit 2026-12-23: `recover new-key` and the setup wrote the configuration with no lock, and an
// update taken back meanwhile put the copy it had made over the new key
test('every script that changes the installation runs under the lock', () => {
	for (const file of ['scripts/restore.mjs', 'scripts/recover.mjs', 'scripts/setup.mjs']) {
		const text = readFileSync(join(root, file), 'utf8');
		assert.match(text, /underAdminLock\(\);/, `${file} takes no lock`);
	}
});
