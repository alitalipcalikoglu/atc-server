import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { durationsOf, merged } from './e2e-durations.mjs';
import { dealShards, PROJECTS, shardOf } from './lib/e2e-shards.mjs';

const files = readdirSync(new URL('../e2e/', import.meta.url)).filter((f) => f.endsWith('.e2e.ts'));
const durations = JSON.parse(
	readFileSync(new URL('../e2e/durations.json', import.meta.url), 'utf8')
);
/** What CI runs with (.github/workflows/ci.yml). */
const PARTS = Number(
	/shard: \[([\d, ]+)\]/
		.exec(readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8'))[1]
		.split(',').length
);

test('every file of every project runs in exactly one part', () => {
	const parts = dealShards(durations, files, PARTS);
	assert.equal(parts.length, PARTS);
	for (const project of PROJECTS)
		assert.deepEqual(parts.flatMap((p) => p[project]).sort(), [...files].sort(), project);
});

test('the phone tests in WebKit run in exactly one part each, dealt by seconds of their own', () => {
	const read = (/** @type {string} */ f) => readFileSync(new URL(f, import.meta.url), 'utf8');
	const own = JSON.parse(read('../e2e/durations-webkit.json'));
	const yml = read('../.github/workflows/webkit.yml');
	const total = Number(/shard: \[([\d, ]+)\]/.exec(yml)[1].split(',').length);
	assert.ok(yml.includes(`E2E_SHARD: \${{ matrix.shard }}/${total}`));
	const parts = dealShards(own, files, total, ['phone']);
	assert.deepEqual(parts.flatMap((p) => p.phone).sort(), [...files].sort());
	assert.deepEqual(
		parts.flatMap((p) => p.desktop),
		[]
	);
});

test('a file nobody measured is dealt too, and the same input gives the same parts', () => {
	const withNew = [...files, 'zz-new.e2e.ts'];
	const parts = dealShards(durations, withNew, PARTS);
	for (const project of PROJECTS)
		assert.equal(parts.filter((p) => p[project].includes('zz-new.e2e.ts')).length, 1);
	assert.deepEqual(dealShards(durations, [...withNew].reverse(), PARTS), parts);
});

test('no part is much longer than its share, the longest file apart', () => {
	const parts = dealShards(durations, files, PARTS);
	const total = parts.reduce((sum, p) => sum + p.seconds, 0);
	const longest = Math.max(...Object.values(durations));
	const most = Math.max(...parts.map((p) => p.seconds));
	assert.ok(most <= Math.max(longest, (total / PARTS) * 1.25), `${most} s of ${total} s`);
});

test('the part is named as "n/total"; anything else is refused', () => {
	assert.equal(shardOf(undefined, durations, files), null);
	assert.deepEqual(shardOf(`2/${PARTS}`, durations, files), dealShards(durations, files, PARTS)[1]);
	for (const bad of ['0/4', '5/4', '2', 'a/b', '2/4x'])
		assert.throws(() => shardOf(bad, durations, files), /E2E_SHARD/, bad);
});

test('reads the seconds of each file and project from the log of a job', () => {
	const log = [
		'2026-12-24T01:00:00.0000000Z Running 5 tests using 1 worker',
		'2026-12-24T01:00:01.0000000Z [1/5] [desktop] › e2e/a.e2e.ts:3:1 › first',
		'2026-12-24T01:00:05.0000000Z [2/5] [desktop] › e2e/a.e2e.ts:9:1 › second',
		'2026-12-24T01:00:11.0000000Z [3/5] [desktop] › e2e/b.e2e.ts:3:1 › third',
		'2026-12-24T01:00:12.5000000Z [4/5] [phone] › e2e/a.e2e.ts:3:1 › first @phone',
		'2026-12-24T01:00:20.0000000Z   4 passed (19.0s)',
		'2026-12-24T01:00:30.0000000Z Post job cleanup.'
	].join('\n');
	assert.deepEqual(durationsOf(log), {
		'desktop a.e2e.ts': 10,
		'desktop b.e2e.ts': 1.5,
		'phone a.e2e.ts': 7.5
	});
	assert.deepEqual(merged([log, log]), {
		'desktop a.e2e.ts': 20,
		'desktop b.e2e.ts': 3,
		'phone a.e2e.ts': 15
	});
	assert.deepEqual(durationsOf('nothing of a test run'), {});
});
