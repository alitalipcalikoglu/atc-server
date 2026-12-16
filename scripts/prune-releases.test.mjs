import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const script = new URL('../install/prune-releases.sh', import.meta.url).pathname;

test('keeps the newest releases and the one pm2 runs from', () => {
	const dir = mkdtempSync(join(tmpdir(), 'atc-prune-'));
	try {
		for (let i = 1; i <= 6; i++) {
			const r = join(dir, 'releases', `r${i}`);
			mkdirSync(r, { recursive: true });
			utimesSync(r, i * 1000, i * 1000);
		}
		const left = () => readdirSync(join(dir, 'releases')).sort();
		writeFileSync(join(dir, 'pm2-release'), `${join(dir, 'releases', 'r2')}\n`);
		execFileSync(script, [dir]);
		assert.deepEqual(left(), ['r2', 'r4', 'r5', 'r6']);
		rmSync(join(dir, 'pm2-release'));
		execFileSync(script, [dir]);
		assert.deepEqual(left(), ['r4', 'r5', 'r6']);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
