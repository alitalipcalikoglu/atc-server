import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verdict } from './perf-verdict.mjs';

// review: the comparison went green whatever the soak said, and with measurements missing
test('tells a failed or unmeasured version from a slow one', () => {
	const dir = mkdtempSync(join(tmpdir(), 'perf-'));
	try {
		writeFileSync(join(dir, 'idle-1.0.0.json'), '{"panel":{"rssMb":100}}');
		writeFileSync(
			join(dir, 'soak-1.0.0-1.json'),
			JSON.stringify({ problems: ['p95 900 ms > 800'] })
		);
		writeFileSync(
			join(dir, 'soak-1.0.0-2.json'),
			JSON.stringify({ problems: ['12 answers 5xx', 'panel restarted during the run'] })
		);
		const r = verdict(dir, 3, ['1.0.0', '2.0.0']);
		assert.deepEqual(r.overages, ['soak-1.0.0-1.json: p95 900 ms > 800']);
		assert.deepEqual(r.failures, [
			'soak-1.0.0-2.json: 12 answers 5xx',
			'soak-1.0.0-2.json: panel restarted during the run',
			'soak-1.0.0-3.json: missing',
			'idle-2.0.0.json: missing',
			'soak-2.0.0-1.json: missing',
			'soak-2.0.0-2.json: missing',
			'soak-2.0.0-3.json: missing'
		]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
