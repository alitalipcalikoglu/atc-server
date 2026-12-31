import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { watchSyncs, writeDurable } from './lib/durable.mjs';

// regression: the setup wrote the only copy of the keys without forcing it to the disk
test('a file and the folder that names it are on the disk, with its mode, and nothing is left beside it', () => {
	const dir = mkdtempSync(join(tmpdir(), 'atc-durable-'));
	const synced = [];
	watchSyncs((path) => synced.push(path));
	try {
		const file = join(dir, 'panel.env');
		writeFileSync(file, 'old', { mode: 0o600 });
		writeDurable(file, 'APP_KEY=x\n', { mode: 0o640 });
		assert.equal(readFileSync(file, 'utf8'), 'APP_KEY=x\n');
		assert.equal(statSync(file).mode & 0o777, 0o640);
		assert.deepEqual(readdirSync(dir), ['panel.env']);
		assert.deepEqual(synced, [file, dir]);
	} finally {
		watchSyncs(null);
		rmSync(dir, { recursive: true, force: true });
	}
});

test('the setup writes its files that way', () => {
	const setup = readFileSync(new URL('./setup.mjs', import.meta.url), 'utf8');
	assert.doesNotMatch(setup, /writeFileSync|renameSync/);
	assert.match(setup, /writeDurable\(`\$\{CONF_DIR\}/);
});
