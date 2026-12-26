// The coverage page: which file is named where (audit 2026-12-23: nothing measured what no test ran).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { areasOf, filesOf, report } from './lib/coverage-table.mjs';

const lines = (total, covered) => ({ lines: { total, covered, skipped: 0, pct: 0 } });
const summary = {
	total: lines(1000, 500),
	'/repo/src/lib/server/host/file-actions.ts': lines(106, 0),
	'/repo/src/lib/server/apps/apps.ts': lines(200, 180),
	'/repo/agent/src/ops/vpn.ts': lines(276, 221),
	'/repo/src/routes/api/health/+server.ts': lines(40, 10),
	'/repo/src/lib/format.ts': lines(20, 20),
	'/repo/src/lib/empty.ts': lines(0, 0)
};

test('files come relative to the repository, the least covered first', () => {
	const files = filesOf(summary, '/repo');
	assert.deepEqual(
		files.map((f) => [f.file, f.pct]),
		[
			['src/lib/server/host/file-actions.ts', 0],
			['src/routes/api/health/+server.ts', 25],
			['agent/src/ops/vpn.ts', 80.1],
			['src/lib/server/apps/apps.ts', 90],
			['src/lib/format.ts', 100],
			['src/lib/empty.ts', 100]
		]
	);
});

test('each file counts in its area, a server file not as shared code', () => {
	const areas = Object.fromEntries(areasOf(filesOf(summary, '/repo')).map((a) => [a.name, a]));
	assert.equal(areas['Panel server'].files, 2);
	assert.equal(areas['Panel server'].untouched, 1);
	assert.equal(areas['Panel server'].pct, 58.8);
	assert.equal(areas['Root agent'].total, 276);
	assert.equal(areas['Shared and browser code'].files, 2);
	// a file without a line is not one no test ran
	assert.equal(areas['Shared and browser code'].untouched, 0);
	assert.equal(areas.All.total, 642);
});

test('the page names the files no test runs and the least covered ones apart', () => {
	const text = report(summary, '/repo', { least: 2, minLines: 30 });
	const [, untouched, least] = text.split('### ');
	assert.match(untouched, /^Files no test runs a line of \(1\)/);
	assert.match(untouched, /`src\/lib\/server\/host\/file-actions\.ts` \| 106/);
	assert.match(least, /^The 2 least covered files of 30 lines and more/);
	assert.match(least, /health\/\+server\.ts` \| 40 \| 25 %/);
	assert.match(least, /vpn\.ts` \| 276 \| 80\.1 %/);
	assert.doesNotMatch(least, /apps\.ts|format\.ts|file-actions/);
});
