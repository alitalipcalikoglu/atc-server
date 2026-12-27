// What a run of scripts/soak.mjs is judged by: the budgets, the latencies kept as histograms, and
// the verdict over the samples. Pure, so that a wrong limit is found by a test and not by a run.
import { floorGrowth } from './heap-floor.mjs';

/** Limits: what "flat" and "fast" mean for this test. */
const P95_MS = 800;
const GROWTH_MB = 25;
const GROWTH_FDS = 20;
const WAL_MB = 64;
const QUERY_MS = 200;
const LOOP_MS = 200;
/** More child processes at the end than after the warm-up: streams come and go, watchers must too. */
const GROWTH_CHILDREN = 4;
const WARMUP_S = 180;

export const pct = (list, p) => {
	if (list.length === 0) return 0;
	const s = [...list].sort((a, b) => a - b);
	return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};

/**
 * Latencies of a group in buckets 5 % apart (1 ms … 10 min): percentiles of a 72-hour run without
 * keeping every request in memory.
 */
const BUCKETS = Array.from({ length: 280 }, (_, i) => 1.05 ** i);
export function histogram() {
	return { counts: new Array(BUCKETS.length + 1).fill(0), n: 0, failed: 0 };
}
export function record(h, ms) {
	let lo = 0;
	let hi = BUCKETS.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (BUCKETS[mid] < ms) lo = mid + 1;
		else hi = mid;
	}
	h.counts[lo]++;
	h.n++;
}
function quantile(h, p) {
	if (h.n === 0) return 0;
	let seen = 0;
	const want = Math.ceil((p / 100) * h.n);
	for (let i = 0; i < h.counts.length; i++) {
		seen += h.counts[i];
		if (seen >= want) return Math.round(BUCKETS[Math.min(i, BUCKETS.length - 1)]);
	}
	return Math.round(BUCKETS.at(-1));
}

export const groupSummary = (set) =>
	Object.fromEntries(
		Object.entries(set)
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([g, h]) => [
				g,
				{
					n: h.n,
					failed: h.failed,
					errorPct: h.n ? Math.round((h.failed / h.n) * 10000) / 100 : 0,
					p50: quantile(h, 50),
					p95: quantile(h, 95),
					p99: quantile(h, 99)
				}
			])
	);

/**
 * The verdict: `findings` (kind, code, text), their texts as `problems`, and the figures the report
 * shows. `expected`: the paths that have to have answered, and how often.
 */
export function judge({
	samples,
	totals,
	groups,
	okByPath,
	minutes,
	transfers,
	terminals,
	expected
}) {
	// growth: the median of the last fifth against the median just after the warm-up. Heaps and
	// allocators grow to their working size in the first minutes (CI: the agent's RSS rose 29 MB in a
	// 5-minute run and then stayed flat); what grows after that is what counts.
	const fifth = Math.max(1, Math.floor(samples.length / 5));
	const med = (rows, k) =>
		pct(
			rows.map((r) => r[k]).filter((v) => Number.isFinite(v)),
			50
		);
	const warm = samples.filter((r) => r.t > Math.min(WARMUP_S, (minutes * 60) / 2));
	const early = warm.slice(0, Math.max(1, Math.floor(warm.length / 4)));
	const late = samples.slice(-fifth);
	/**
	 * What went wrong, each with its kind: `budget` (slower or larger than allowed: measured all the
	 * same) or `failure` (the service failed, or a protection did not answer). A comparison of versions
	 * fails on failures only (scripts/perf-verdict.mjs).
	 */
	const findings = [];
	const problem = (kind, code, text) => findings.push({ kind, code, text });
	for (const k of ['panel', 'agent']) {
		const restarted = new Set(samples.map((r) => r[`${k}Pid`])).size > 1;
		if (restarted) problem('failure', 'restart', `${k} restarted during the run`);
		const grow = med(late, `${k}Rss`) - med(early, `${k}Rss`);
		if (grow > GROWTH_MB)
			problem('budget', 'rss-growth', `${k} RSS grew ${grow.toFixed(1)} MB after the warm-up`);
		const fds = med(late, `${k}Fds`) - med(early, `${k}Fds`);
		if (fds > GROWTH_FDS) problem('budget', 'fd-growth', `${k} file descriptors grew by ${fds}`);
		const children = med(late, `${k}Children`) - med(early, `${k}Children`);
		if (children > GROWTH_CHILDREN)
			problem('budget', 'child-growth', `${k} holds ${children} more child processes`);
	}
	// the agent's heap: growth here is a leak whatever the RSS does
	const heapGrow = floorGrowth(samples.map((r) => r.agentHeap));
	if (Number.isFinite(heapGrow) && heapGrow > GROWTH_MB / 2)
		problem(
			'budget',
			'heap-growth',
			`floor of the agent heap rose ${heapGrow.toFixed(1)} MB after the first minute`
		);
	const p95 = pct(
		samples.map((r) => r.p95),
		95
	);
	if (p95 > P95_MS) problem('budget', 'p95', `p95 ${p95} ms > ${P95_MS}`);
	// the database: a WAL that keeps growing is a reader or a checkpoint that never finishes
	const walMax = Math.max(0, ...samples.map((r) => r.walMb));
	if (walMax > WAL_MB) problem('budget', 'wal', `WAL reached ${walMax} MB > ${WAL_MB}`);
	const queryP95 = pct(
		samples.map((r) => r.queryMs),
		95
	);
	if (queryP95 > QUERY_MS)
		problem('budget', 'query-p95', `database reads p95 ${queryP95} ms > ${QUERY_MS}`);
	// a blocked event loop stops every page at once; the median rides over a single slow minute
	const loop = Object.fromEntries(
		['panelLoopP99', 'agentLoopP99'].map((k) => [
			k,
			pct(
				samples.map((r) => r[k]).filter((v) => v !== null),
				50
			)
		])
	);
	for (const [k, v] of Object.entries(loop))
		if (v > LOOP_MS) problem('budget', 'event-loop', `${k} median ${v} ms > ${LOOP_MS}`);
	if (totals.status5xx > 0) problem('failure', '5xx', `${totals.status5xx} answers 5xx`);
	if (totals.errors > 0) problem('failure', 'request-errors', `${totals.errors} requests failed`);
	if (totals.unexpected > 0)
		problem('failure', 'unexpected-answers', `${totals.unexpected} unexpected answers`);
	if (transfers.failed > 0 || (transfers.wanted > 0 && transfers.done === 0))
		problem(
			'failure',
			'transfers',
			`${transfers.failed} file transfers failed, ${transfers.done} done`
		);
	if (terminals.failed > 0 || (terminals.wanted > 0 && terminals.done === 0))
		problem('failure', 'terminals', `${terminals.failed} terminals failed, ${terminals.done} done`);
	// every path of the valid traffic answered often enough to be measured
	// (the logs together: which app or container a stream took is chance)
	const logsOk = expected.logStreams.reduce((n, path) => n + (okByPath.get(path) ?? 0), 0);
	if (expected.logStreams.length > 0 && logsOk < expected.minStream)
		problem(
			'failure',
			'missing-answers',
			`log streams: ${logsOk} successful answers < ${expected.minStream}`
		);
	for (const path of [...expected.pages, ...expected.streams]) {
		const want = expected.streams.includes(path) ? expected.minStream : expected.min;
		const got = okByPath.get(path) ?? 0;
		if (got < want)
			problem('failure', 'missing-answers', `${path}: ${got} successful answers < ${want}`);
	}
	// the limits answered the abuse: a wrong key from one address ends in 429
	if ((groups['abuse.wrongKey']?.n ?? 0) > 50 && totals.limited === 0)
		problem('failure', 'no-rate-limit', 'no 429 for the wrong keys');
	return {
		findings,
		problems: findings.map((f) => f.text),
		p95,
		loop,
		database: { walMaxMb: walMax, queryP95Ms: queryP95, dbMb: samples.at(-1)?.dbMb ?? 0 }
	};
}
