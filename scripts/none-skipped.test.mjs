// CI counts a real test only when it ran: scripts/none-skipped.sh reads the summary of the run.
import { tempDir } from './lib/temp-dir.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
function verdict(output) {
	const dir = tempDir('none-skipped-');
	writeFileSync(join(dir, 'run.log'), output);
	return spawnSync('bash', [join(root, 'scripts/none-skipped.sh'), join(dir, 'run.log')]).status;
}

test('a run in which every test ran passes', () => {
	assert.equal(verdict(' Test Files  2 passed (2)\n      Tests  9 passed (9)\n'), 0);
});

// regression: a real test leaves itself out where its agent or engine is missing, and
// the job stayed green with nothing run
test('a run that left tests out fails, and so does one without a summary', () => {
	assert.equal(
		verdict(' Test Files  2 passed | 1 skipped (3)\n      Tests  9 passed | 3 skipped (12)\n'),
		1
	);
	assert.equal(verdict(' Test Files  2 passed (2)\n      Tests  9 passed | 1 skipped (10)\n'), 1);
	assert.equal(verdict(''), 1);
	assert.equal(verdict('npm error code 1\n'), 1);
});

// regression: in CI the summary comes coloured; it was not found and every part failed
// with all its tests passed
test('a coloured summary is read like a plain one', () => {
	const esc = '\u001b';
	const passed = `${esc}[2m Test Files ${esc}[22m ${esc}[1m${esc}[32m2 passed${esc}[39m${esc}[22m${esc}[90m (2)${esc}[39m\n${esc}[2m      Tests ${esc}[22m ${esc}[1m${esc}[32m9 passed${esc}[39m${esc}[22m${esc}[90m (9)${esc}[39m\n`;
	assert.equal(verdict(passed), 0);
	const left = `${esc}[2m      Tests ${esc}[22m ${esc}[1m${esc}[32m9 passed${esc}[39m${esc}[22m${esc}[2m | ${esc}[22m${esc}[33m3 skipped${esc}[39m${esc}[90m (12)${esc}[39m\n`;
	assert.equal(verdict(left), 1);
});

// regression: the unit tests of CI could leave out the check of Node's signature and stay green
test('the summary of node --test is read too, and CI has both read', () => {
	assert.equal(verdict('ℹ tests 9\nℹ pass 9\nℹ fail 0\nℹ skipped 0\nℹ todo 0\n'), 0);
	assert.equal(verdict('# tests 9\n# pass 8\n# skipped 1\n'), 1);
	assert.equal(verdict('ℹ tests 0\nℹ pass 0\nℹ skipped 0\n'), 1);
	const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
	for (const log of ['unit', 'scripts'])
		assert.ok(ci.includes(`bash scripts/none-skipped.sh "$RUNNER_TEMP/${log}.log"`), log);
});

test('the real tests of CI are read by it, in every part', () => {
	const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
	assert.match(ci, /npm run test:real -- "\$@" 2>&1 \| tee "\$RUNNER_TEMP\/real\.log"/);
	assert.match(ci, /bash scripts\/none-skipped\.sh "\$RUNNER_TEMP\/real\.log"/);
	// which files a part takes: scripts/real-parts.test.mjs
	assert.match(ci, /set -- \$\(node scripts\/real-parts\.mjs/);
});
