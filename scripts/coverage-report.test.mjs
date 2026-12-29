// The coverage page: which file is named where (before: nothing measured what no test ran).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { areasOf, fallen, filesOf, report } from './lib/coverage-table.mjs';
import { joined, linesOf, summaryOf } from './lib/e2e-lines.mjs';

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

// regression: the browser tests were not measured, and nothing told that an area lost its tests
test('an area that lost more than two points is told, one that moved a little is not', () => {
	const now = { '/repo/src/routes/a.ts': lines(100, 50), '/repo/agent/src/b.ts': lines(100, 79) };
	assert.deepEqual(fallen(now, '/repo', { Routes: 60, 'Root agent': 80, 'Panel server': 90 }), [
		'Routes: 50 % of the lines are run, 60 % before'
	]);
});

test('a line counts when any part of the browser tests ran it', () => {
	const at = (line) => ({ start: { line, column: 0 }, end: { line, column: 9 } });
	const statementMap = { 0: at(1), 1: at(1), 2: at(4) };
	assert.deepEqual(linesOf({ statementMap, s: { 0: 0, 1: 3, 2: 0 } }), { 1: 3, 4: 0 });
	const files = joined([{ 'a.ts': { 1: 0, 4: 0 } }, { 'a.ts': { 1: 2, 4: 0 }, 'b.ts': { 1: 0 } }]);
	assert.deepEqual(summaryOf(files), {
		'a.ts': { lines: { total: 2, covered: 1 } },
		'b.ts': { lines: { total: 1, covered: 0 } }
	});
});

// regression: measured, every small file of a page named its map, and two pages were over their budget
test('a measured build keeps its maps out of the files a page loads', () => {
	const config = readFileSync(new URL('../vite.config.ts', import.meta.url), 'utf8');
	assert.match(config, /sourcemap: process\.env\.E2E_COVERAGE \? 'hidden' : false/);
});
