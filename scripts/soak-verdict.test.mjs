import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupSummary, histogram, judge, record } from './lib/soak-verdict.mjs';

/** A quiet run of ten minutes, a look every ten seconds. */
const quiet = () =>
	Array.from({ length: 60 }, (_, i) => ({
		t: i * 10,
		p95: 40,
		panelPid: 1,
		agentPid: 2,
		panelRss: 120,
		agentRss: 60,
		agentHeap: 20,
		panelFds: 30,
		agentFds: 20,
		panelChildren: 0,
		agentChildren: 1,
		walMb: 4,
		dbMb: 10,
		queryMs: 5,
		panelLoopP99: 12,
		agentLoopP99: null
	}));
const run = (over = {}) => ({
	samples: quiet(),
	totals: { requests: 9000, errors: 0, status5xx: 0, unexpected: 0, limited: 40 },
	groups: { 'abuse.wrongKey': { n: 100 } },
	okByPath: new Map([
		['/', 60],
		['/api/v1/apps', 60],
		['/api/stats', 5],
		['/logs/a', 3],
		['/logs/b', 2]
	]),
	minutes: 10,
	transfers: { wanted: 1, done: 2, failed: 0 },
	terminals: { wanted: 1, done: 2, failed: 0 },
	expected: {
		pages: ['/', '/api/v1/apps'],
		streams: ['/api/stats'],
		logStreams: ['/logs/a', '/logs/b'],
		min: 50,
		minStream: 5
	},
	...over
});
const codes = (r) => judge(r).findings.map((f) => `${f.kind} ${f.code}`);
/** The samples of the second half changed. */
const later = (change) => quiet().map((r, i) => (i < 30 ? r : { ...r, ...change(r, i) }));

test('a quiet run has nothing to say', () => {
	const r = judge(run());
	assert.deepEqual(r.problems, []);
	assert.equal(r.p95, 40);
	assert.deepEqual(r.database, { walMaxMb: 4, queryP95Ms: 5, dbMb: 10 });
	assert.equal(r.loop.panelLoopP99, 12);
});

test('growth after the warm-up is over the budget, growth in the first minutes is not', () => {
	const warmed = quiet().map((r, i) => (i < 15 ? { ...r, panelRss: 60, panelFds: 5 } : r));
	assert.deepEqual(codes(run({ samples: warmed })), []);
	const grown = later(() => ({ panelRss: 160, agentFds: 60, panelChildren: 6 }));
	assert.deepEqual(codes(run({ samples: grown })), [
		'budget rss-growth',
		'budget child-growth',
		'budget fd-growth'
	]);
	const leak = quiet().map((r, i) => ({ ...r, agentHeap: 20 + i }));
	assert.deepEqual(codes(run({ samples: leak })), ['budget heap-growth']);
});

test('slow is over the budget, a service that failed is a failure', () => {
	const slow = later(() => ({ p95: 900, walMb: 70, queryMs: 300 })).map((r) => ({
		...r,
		panelLoopP99: 250
	}));
	assert.deepEqual(codes(run({ samples: slow })), [
		'budget p95',
		'budget wal',
		'budget query-p95',
		'budget event-loop'
	]);
	assert.deepEqual(codes(run({ samples: later(() => ({ agentPid: 9 })) })), ['failure restart']);
	const totals = { requests: 1, errors: 1, status5xx: 2, unexpected: 3, limited: 0 };
	assert.deepEqual(codes(run({ totals })), [
		'failure 5xx',
		'failure request-errors',
		'failure unexpected-answers',
		'failure no-rate-limit'
	]);
});

test('what was asked for and never came is a failure', () => {
	assert.deepEqual(
		codes(
			run({
				okByPath: new Map([['/', 49]]),
				transfers: { wanted: 1, done: 0, failed: 0 },
				terminals: { wanted: 0, done: 0, failed: 0 }
			})
		),
		[
			'failure transfers',
			'failure missing-answers',
			'failure missing-answers',
			'failure missing-answers',
			'failure missing-answers'
		]
	);
});

test('the percentiles of a histogram stay within its 5 % buckets', () => {
	const h = histogram();
	for (let ms = 1; ms <= 1000; ms++) record(h, ms);
	h.failed = 10;
	const { all } = groupSummary({ all: h });
	assert.equal(all.n, 1000);
	assert.equal(all.errorPct, 1);
	for (const [k, want] of [
		['p50', 500],
		['p95', 950],
		['p99', 990]
	])
		assert.ok(Math.abs(all[k] - want) <= want * 0.05 + 1, `${k} ${all[k]}`);
	assert.equal(groupSummary({ none: histogram() }).none.p95, 0);
});
