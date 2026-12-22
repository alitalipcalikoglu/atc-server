import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crashes, verdict } from './perf-verdict.mjs';

const idle = {
	panel: { memoryMb: 90, rssMb: 117, cpuPercent: 0.5 },
	agent: { memoryMb: 40, rssMb: 60, cpuPercent: 0.2 },
	databaseMb: 3
};
const soak = (findings) => ({
	p95: 40,
	totals: { requests: 9000 },
	groups: { 'valid.api': { p95: 10 }, 'valid.page': { p95: 30 } },
	findings
});

const inFolder = (files, fn) => {
	const dir = mkdtempSync(join(tmpdir(), 'perf-'));
	try {
		for (const [name, data] of Object.entries(files))
			writeFileSync(join(dir, name), typeof data === 'string' ? data : JSON.stringify(data));
		return fn(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
};

// review: the comparison went green whatever the soak said, and with measurements missing
test('tells a failed or unmeasured version from a slow one', () =>
	inFolder(
		{
			'idle-1.0.0.json': idle,
			'soak-1.0.0-1.json': soak([{ kind: 'budget', code: 'p95', text: 'p95 900 ms > 800' }]),
			'soak-1.0.0-2.json': soak([
				{ kind: 'failure', code: '5xx', text: '12 answers 5xx' },
				{ kind: 'failure', code: 'restart', text: 'panel restarted during the run' }
			])
		},
		(dir) => {
			const r = verdict(dir, 3, ['1.0.0', '2.0.0']);
			assert.deepEqual(r.overages, ['soak-1.0.0-1.json: p95: p95 900 ms > 800']);
			assert.deepEqual(r.failures, [
				'soak-1.0.0-2.json: 5xx: 12 answers 5xx',
				'soak-1.0.0-2.json: restart: panel restarted during the run',
				'soak-1.0.0-3.json: missing',
				'idle-2.0.0.json: missing',
				'soak-2.0.0-1.json: missing',
				'soak-2.0.0-2.json: missing',
				'soak-2.0.0-3.json: missing'
			]);
		}
	));

// review: valid JSON without numbers (null, {}, a field missing) passed, a rate limit that did not
// answer counted as a budget overage, and the exit codes written down were not read
test('fails on measurements without numbers, a silent rate limit and a crashed step', () =>
	inFolder(
		{
			'idle-1.0.0.json': 'null',
			'soak-1.0.0-1.json': {},
			'soak-1.0.0-2.json': soak([
				{ kind: 'failure', code: 'no-rate-limit', text: 'no 429 for the wrong keys' }
			]),
			'exit-codes.txt': 'soak 1.0.0 round 3 exit 1\nsoak 1.0.0 round 3 exit 137\n'
		},
		(dir) => {
			const r = verdict(dir, 2, ['1.0.0']);
			assert.deepEqual(r.overages, []);
			assert.deepEqual(r.failures, [
				'idle-1.0.0.json: no numbers for not an object',
				'soak-1.0.0-1.json: no numbers for p95, totals.requests, groups.valid.api, groups.valid.page, findings',
				'soak-1.0.0-2.json: no-rate-limit: no 429 for the wrong keys',
				'crashed: soak 1.0.0 round 3 exit 137'
			]);
		}
	));

test('reads exit codes: 1 is over a budget, anything else a crash', () => {
	assert.deepEqual(crashes('resource-budget 1.0.0 exit 1\nresource-budget 1.0.0 exit 2\n'), [
		'resource-budget 1.0.0 exit 2'
	]);
});
