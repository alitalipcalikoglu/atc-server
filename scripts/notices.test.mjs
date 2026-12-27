import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NOTICES, notices } from './notices.mjs';

// the release carried no word of the licenses of what it is made with, pm2's AGPL among them
test('the notices name every package of the lock file', () => {
	assert.ok(
		readFileSync(NOTICES, 'utf8') === notices(),
		'THIRD-PARTY-NOTICES.md is out of date: run node scripts/notices.mjs'
	);
	assert.match(notices(), /### AGPL-3\.0\n\npm2\n/);
});

test('a package without a license stops it', () => {
	assert.throws(() => notices({ packages: { 'node_modules/x': {} } }), /x: no license/);
});
