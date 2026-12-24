// CI counts a real test only when it ran: scripts/none-skipped.sh reads the summary of the run.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
function verdict(output) {
	const dir = mkdtempSync(join(tmpdir(), 'none-skipped-'));
	try {
		writeFileSync(join(dir, 'run.log'), output);
		return spawnSync('bash', [join(root, 'scripts/none-skipped.sh'), join(dir, 'run.log')]).status;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test('a run in which every test ran passes', () => {
	assert.equal(verdict(' Test Files  2 passed (2)\n      Tests  9 passed (9)\n'), 0);
});

// regression (2026-12-24): a real test leaves itself out where its agent or engine is missing, and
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

// regression (2026-12-24): in CI the summary comes coloured; it was not found and every part failed
// with all its tests passed
test('a coloured summary is read like a plain one', () => {
	const esc = '\u001b';
	const passed = `${esc}[2m Test Files ${esc}[22m ${esc}[1m${esc}[32m2 passed${esc}[39m${esc}[22m${esc}[90m (2)${esc}[39m\n${esc}[2m      Tests ${esc}[22m ${esc}[1m${esc}[32m9 passed${esc}[39m${esc}[22m${esc}[90m (9)${esc}[39m\n`;
	assert.equal(verdict(passed), 0);
	const left = `${esc}[2m      Tests ${esc}[22m ${esc}[1m${esc}[32m9 passed${esc}[39m${esc}[22m${esc}[2m | ${esc}[22m${esc}[33m3 skipped${esc}[39m${esc}[90m (12)${esc}[39m\n`;
	assert.equal(verdict(left), 1);
});

test('the real tests of CI are read by it, in every part', () => {
	const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
	assert.match(ci, /npm run test:real -- "\$@" 2>&1 \| tee "\$RUNNER_TEMP\/real\.log"/);
	assert.match(ci, /bash scripts\/none-skipped\.sh "\$RUNNER_TEMP\/real\.log"/);
	// every name a part takes is a file that exists
	const names = [...ci.matchAll(/^\s+(?:versions|writes)="([^"]+)"$/gm)].flatMap((m) =>
		m[1].split(' ')
	);
	assert.ok(names.length >= 4);
	for (const name of names)
		assert.doesNotThrow(() => readFileSync(join(root, `e2e-real/${name}.real.spec.ts`)), name);
});
