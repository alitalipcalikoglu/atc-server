import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { realDurations, realFiles, realParts } from './real-parts.mjs';

const read = (/** @type {string} */ f) => readFileSync(new URL(f, import.meta.url), 'utf8');
const durations = JSON.parse(read('../e2e-real/durations.json'));
/** What CI runs with. */
const PARTS = Number(
	/part: \[([\d, ]+)\]/.exec(read('../.github/workflows/ci.yml'))[1].split(',').length
);

test('every real test runs in exactly one part of CI, a new one too', () => {
	const files = [...realFiles(), 'zz-new.real.spec.ts'];
	const parts = realParts(durations, files, PARTS);
	assert.equal(parts.length, PARTS);
	assert.deepEqual(parts.flatMap((p) => p.files).sort(), files.sort());
	assert.match(read('../.github/workflows/ci.yml'), new RegExp(`real-parts\\.mjs .*/${PARTS}\\b`));
});

test('no part is much longer than its share, the longest file apart', () => {
	const parts = realParts(durations, realFiles(), PARTS).map((p) => p.seconds);
	const share = parts.reduce((a, b) => a + b, 0) / PARTS;
	const longest = Math.max(...Object.values(durations));
	assert.ok(Math.max(...parts) <= Math.max(longest, share * 1.25), String(parts));
});

test('reads the seconds of each file from the output of a run', () => {
	const colour = String.fromCharCode(27);
	assert.deepEqual(
		realDurations([
			`2026-12-27T00:00:00Z ${colour}[32m✓${colour}[39m  real  e2e-real/b.real.spec.ts (3 tests) ${colour}[33m45993${colour}[2mms${colour}[22m\n`,
			' ✓  real  e2e-real/a.real.spec.ts (1 test) 17ms\n     ✓ something 58833ms'
		]),
		{ 'a.real.spec.ts': 1, 'b.real.spec.ts': 46 }
	);
});
