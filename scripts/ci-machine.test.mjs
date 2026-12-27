import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const at = (/** @type {string} */ path) => fileURLToPath(new URL(path, import.meta.url));

// Two failures of a run that had nothing to do with what was tested.

test('a try to install the browsers that was broken off does not fail the next one', () => {
	const bin = mkdtempSync(join(tmpdir(), 'atc-ci-'));
	const stub = (/** @type {string} */ name, /** @type {string} */ text) =>
		writeFileSync(join(bin, name), `#!/bin/bash\n${text}\n`, { mode: 0o755 });
	try {
		// the first try is broken off and leaves its apt-get behind, which has the lock
		stub(
			'npx',
			'echo "$*" >> "$BIN/asked"; [ -e "$BIN/lock" ] && exit 100; [ -e "$BIN/second" ] && exit 0; touch "$BIN/lock" "$BIN/second"; exit 124'
		);
		stub(
			'sudo',
			'case "$*" in tee*) cat >/dev/null;; "pkill -x apt-get") rm -f "$BIN/lock";; esac; exit 0'
		);
		stub('pgrep', '[ -e "$BIN/lock" ]');
		const run = spawnSync('bash', [at('./ci-browsers.sh'), 'chromium', 'webkit'], {
			env: { ...process.env, BIN: bin, PATH: `${bin}:${process.env.PATH}` },
			timeout: 60_000
		});
		assert.equal(run.status, 0, String(run.stderr));
		assert.equal(
			readFileSync(join(bin, 'asked'), 'utf8'),
			'playwright install --with-deps chromium webkit\n'.repeat(2)
		);
	} finally {
		rmSync(bin, { recursive: true, force: true });
	}
});

test('no browser test opens a page that does not wait for the app', () => {
	// the sweep reads a page that has no app; the sign-in before the suite waits by itself
	const own = new Set(['fixtures.ts', 'global-setup.ts', 'sweep.e2e.ts']);
	const bare = readdirSync(at('../e2e')).filter(
		(f) =>
			f.endsWith('.ts') &&
			!own.has(f) &&
			readFileSync(at(`../e2e/${f}`), 'utf8').includes('.newPage()')
	);
	assert.deepEqual(bare, [], 'use openPage of e2e/fixtures.ts');
});
