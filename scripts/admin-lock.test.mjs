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
test('install.sh, install/update.sh and restore take the same lock', () => {
	for (const file of ['install.sh', 'install/update.sh', 'scripts/restore.mjs']) {
		const text = readFileSync(join(root, file), 'utf8');
		assert.ok(text.includes(LOCK), `${file} does not take ${LOCK}`);
		assert.ok(text.includes('ATC_ADMIN_LOCK_HELD'), `${file} does not see a lock held for it`);
	}
});
