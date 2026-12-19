// Soak and load test of an installed panel: pages, REST API and event streams (fast, slow and
// abandoned readers) from many workers at once, for minutes or hours. Every 10 s it samples the
// panel's and the agent's memory (cgroup anon, main process RSS), open file descriptors and the
// request latency; at the end it fails when memory or descriptors kept growing, p95 passed its
// limit or the panel answered 5xx / dropped connections. Requests are counted per group (pages with
// a session, the REST API with a valid key, a wrong key, an oversized body, event streams), each with
// its p50/p95/p99 and error rate; a long run also writes one line per hour (--hourly file.jsonl).
//   sudo node scripts/soak.mjs [--minutes 30] [--workers 20] [--streams 10] [--json out.json]
//                              [--hourly out.jsonl]
// It signs in with a session and an API key of its own, made in memory and written straight to the
// database, and removes both when it ends (also on Ctrl-C). Nothing on the server is changed.
// --temp-user: on a clean test machine without an account (CI), a throwaway user is made for the
// run and removed after it; never on a real server, where the setup wizard would be skipped.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');

const arg = (name, fallback) => {
	const i = process.argv.indexOf(name);
	return i >= 0 ? process.argv[i + 1] : fallback;
};
const MINUTES = Number(arg('--minutes', '30'));
const WORKERS = Number(arg('--workers', '20'));
const STREAMS = Number(arg('--streams', '10'));
const OUT = arg('--json', null);
const HOURLY = arg('--hourly', null);
/** The length of an --hourly record; shorter only to try the records out. */
const HOUR_S = Number(arg('--hour-seconds', '3600'));
/** Limits: what "flat" and "fast" mean for this test. */
const P95_MS = 800;
const GROWTH_MB = 25;
const GROWTH_FDS = 20;
/** Shorter runs only show the heap settling after the start: memory growth is not judged. */
const GROWTH_MIN_MINUTES = 30;

const env = readFileSync('/etc/atc-server/panel.env', 'utf8');
const envOf = (k, d) => new RegExp(`^${k}=(.*)$`, 'm').exec(env)?.[1]?.trim() || d;
const BASE = `http://${envOf('HOST', '127.0.0.1')}:${envOf('PORT', '3900')}`;
const DB_PATH = envOf('DATABASE_URL', '/var/lib/atc-server/panel.db');

// ---- credentials of its own ---------------------------------------------------------------------
const sha = (t) => createHash('sha256').update(t).digest('hex');
const db = new Database(DB_PATH, { timeout: 10_000 });
let tempUser = null;
if (process.argv.includes('--temp-user') && !db.prepare(`select id from user limit 1`).get())
	tempUser = db
		.prepare(
			`insert into user (username, password_hash, created_at, updated_at) values (?, '!', ?, ?)`
		)
		.run(
			`soak-${randomUUID().slice(0, 8)}`,
			new Date().toISOString(),
			new Date().toISOString()
		).lastInsertRowid;
const admin = db.prepare(`select id from user order by id limit 1`).get();
if (!admin) throw new Error('no user to run as (on a clean test machine: --temp-user)');
const sessionToken = randomBytes(32).toString('base64url');
const apiToken = `atc_${randomBytes(32).toString('base64url')}`;
const keyId = randomUUID();
const now = new Date();
const later = new Date(now.getTime() + (MINUTES + 30) * 60_000).toISOString();
db.prepare(
	`insert into session (id, user_id, created_at, last_seen_at, expires_at, ip, user_agent, sudo_until)
	 values (?, ?, ?, ?, ?, null, 'atc-soak', ?)`
).run(sha(sessionToken), admin.id, now.toISOString(), now.toISOString(), later, later);
db.prepare(
	`insert into api_key (id, name, prefix, token_hash, scopes, allow_ips, expires_at, created_by, created_at)
	 values (?, 'soak', ?, ?, ?, null, ?, ?, ?)`
).run(
	keyId,
	apiToken.slice(0, 10),
	sha(apiToken),
	JSON.stringify(['server:read', 'sites:read', 'apps:read', 'docker:read', 'docker:write']),
	later,
	admin.id,
	now.toISOString()
);
let cleaned = false;
const cleanup = () => {
	if (cleaned) return;
	cleaned = true;
	db.prepare(`delete from session where id = ?`).run(sha(sessionToken));
	db.prepare(`delete from api_key where id = ?`).run(keyId);
	if (tempUser !== null) db.prepare(`delete from user where id = ?`).run(tempUser);
	db.close();
};
process.on('SIGINT', () => {
	stop = true;
	cleanup();
	process.exit(130);
});

// ---- load ---------------------------------------------------------------------------------------
const cookie = { cookie: `atc_session=${sessionToken}`, 'user-agent': 'atc-soak' };
const bearer = { authorization: `Bearer ${apiToken}`, 'user-agent': 'atc-soak' };
const PAGES = [
	'/',
	'/server',
	'/sites',
	'/apps',
	'/docker',
	'/store',
	'/store?q=a',
	'/store?category=analytics',
	'/uptime',
	'/backups',
	'/settings',
	'/settings?tab=audit'
];
const API = ['server', 'sites', 'apps', 'containers', 'containers?limit=2&offset=1'];
const STREAM_PATHS = ['/api/stats/stream', '/api/journal/stream'];

let stop = false;
let window = { ms: [], errors: 0, status5xx: 0, n: 0 };
const totals = { requests: 0, errors: 0, status5xx: 0, unexpected: 0, limited: 0 };

/**
 * Latencies of a group in buckets 5 % apart (1 ms … 10 min): percentiles of a 72-hour run without
 * keeping every request in memory.
 */
const BUCKETS = Array.from({ length: 280 }, (_, i) => 1.05 ** i);
function histogram() {
	return { counts: new Array(BUCKETS.length + 1).fill(0), n: 0, failed: 0 };
}
function record(h, ms) {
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
const GROUPS = ['page', 'api', 'wrongKey', 'oversized', 'stream'];
const groups = Object.fromEntries(GROUPS.map((g) => [g, histogram()]));
let hourGroups = Object.fromEntries(GROUPS.map((g) => [g, histogram()]));
const groupSummary = (set) =>
	Object.fromEntries(
		Object.entries(set).map(([g, h]) => [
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
const unexpected = new Map();

async function timed(group, url, init, expect) {
	const t = performance.now();
	const fail = () => {
		groups[group].failed++;
		hourGroups[group].failed++;
	};
	try {
		const res = await fetch(BASE + url, { ...init, redirect: 'manual' });
		await res.arrayBuffer();
		const ms = performance.now() - t;
		window.ms.push(ms);
		record(groups[group], ms);
		record(hourGroups[group], ms);
		window.n++;
		totals.requests++;
		if (res.status >= 500) {
			window.status5xx++;
			totals.status5xx++;
		}
		if (res.status === 429) totals.limited++;
		if (!expect.includes(res.status)) {
			fail();
			totals.unexpected++;
			const k = `${init.method ?? 'GET'} ${url} ${res.status}`;
			unexpected.set(k, (unexpected.get(k) ?? 0) + 1);
		}
	} catch (e) {
		groups[group].n++;
		hourGroups[group].n++;
		fail();
		window.errors++;
		totals.errors++;
		const k = `${url} ${e.cause?.code ?? e.message}`;
		unexpected.set(k, (unexpected.get(k) ?? 0) + 1);
	}
}

const pick = (list) => list[Math.floor(Math.random() * list.length)];

async function worker(i) {
	while (!stop) {
		const r = Math.random();
		if (r < 0.5) await timed('page', pick(PAGES), { headers: cookie }, [200]);
		// one key may make 120 requests a minute: past it 429 is the right answer
		else if (r < 0.9) await timed('api', `/api/v1/${pick(API)}`, { headers: bearer }, [200, 429]);
		else if (r < 0.95)
			// an oversized body: refused while it streams in
			await timed(
				'oversized',
				'/api/v1/containers/soak-no-such/restart',
				{
					method: 'POST',
					headers: { ...bearer, 'content-type': 'application/json' },
					body: 'x'.repeat(256 * 1024)
				},
				[413, 429]
			);
		else
			await timed(
				'wrongKey',
				'/api/v1/server',
				{ headers: { authorization: 'Bearer atc_wrong' } },
				[401, 429]
			);
		// a little think time, different per worker
		await new Promise((res) => setTimeout(res, 20 + (i % 5) * 10));
	}
}

/** Event streams: some read along, some never read (a stalled client), all end and come back. */
async function streamer(i) {
	const stalled = i % 3 === 0;
	while (!stop) {
		const ac = new AbortController();
		const lifetime = 5_000 + Math.random() * 25_000;
		const timer = setTimeout(() => ac.abort(), lifetime);
		const t = performance.now();
		try {
			const res = await fetch(BASE + pick(STREAM_PATHS), { headers: cookie, signal: ac.signal });
			// a stream is timed to its first answer: the headers
			const ms = performance.now() - t;
			record(groups.stream, ms);
			record(hourGroups.stream, ms);
			if (res.status !== 200) {
				groups.stream.failed++;
				hourGroups.stream.failed++;
				totals.unexpected++;
				unexpected.set(`stream ${res.status}`, (unexpected.get(`stream ${res.status}`) ?? 0) + 1);
				await res.body?.cancel();
			} else if (stalled) {
				// hold the connection without reading until the abort
				await new Promise((r) => ac.signal.addEventListener('abort', r, { once: true }));
			} else {
				const reader = res.body.getReader();
				while (!(await reader.read()).done);
			}
		} catch {
			// aborted on purpose
		} finally {
			clearTimeout(timer);
		}
	}
}

// ---- measurements -------------------------------------------------------------------------------
const UNITS = { panel: 'atc-panel', agent: 'atc-agent' };
const cg = (u) => `/sys/fs/cgroup/system.slice/${u}.service`;
const field = (text, key) => Number(new RegExp(`^${key} (\\d+)$`, 'm').exec(text)?.[1] ?? NaN);
const pidOf = (u) =>
	Number(
		readFileSync(`${cg(u)}/cgroup.procs`, 'utf8')
			.trim()
			.split('\n')[0]
	);
const MB = 1024 * 1024;
function sample() {
	const out = {};
	for (const [k, u] of Object.entries(UNITS)) {
		const pid = pidOf(u);
		const status = readFileSync(`/proc/${pid}/status`, 'utf8');
		out[k] = {
			anonMb: field(readFileSync(`${cg(u)}/memory.stat`, 'utf8'), 'anon') / MB,
			rssMb: Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] ?? NaN) / 1024,
			fds: readdirSync(`/proc/${pid}/fd`).length,
			pid
		};
	}
	return out;
}
const pct = (list, p) => {
	if (list.length === 0) return 0;
	const s = [...list].sort((a, b) => a - b);
	return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};

const samples = [];
let hoursWritten = 0;
const started = Date.now();
const runs = [
	...Array.from({ length: WORKERS }, (_, i) => worker(i)),
	...Array.from({ length: STREAMS }, (_, i) => streamer(i))
];
const meter = (async () => {
	while (!stop) {
		await new Promise((r) => setTimeout(r, 10_000));
		const s = sample();
		const w = window;
		window = { ms: [], errors: 0, status5xx: 0, n: 0 };
		const row = {
			t: Math.round((Date.now() - started) / 1000),
			rps: Math.round(w.n / 10),
			p50: Math.round(pct(w.ms, 50)),
			p95: Math.round(pct(w.ms, 95)),
			errors: w.errors,
			status5xx: w.status5xx,
			...Object.fromEntries(
				Object.entries(s).flatMap(([k, v]) => [
					[`${k}Rss`, Math.round(v.rssMb * 10) / 10],
					[`${k}Anon`, Math.round(v.anonMb * 10) / 10],
					[`${k}Fds`, v.fds],
					[`${k}Pid`, v.pid]
				])
			)
		};
		samples.push(row);
		if (HOURLY && row.t >= (hoursWritten + 1) * HOUR_S) {
			hoursWritten++;
			const hour = {
				hour: hoursWritten,
				at: new Date().toISOString(),
				panelRss: row.panelRss,
				agentRss: row.agentRss,
				panelFds: row.panelFds,
				agentFds: row.agentFds,
				groups: groupSummary(hourGroups)
			};
			hourGroups = Object.fromEntries(GROUPS.map((g) => [g, histogram()]));
			appendFileSync(HOURLY, JSON.stringify(hour) + '\n');
		}
		console.log(
			`${String(row.t).padStart(5)}s ${String(row.rps).padStart(4)} req/s p50 ${row.p50} p95 ${row.p95} ms` +
				`  panel ${row.panelRss} MB ${row.panelFds} fd  agent ${row.agentRss} MB ${row.agentFds} fd` +
				(row.errors || row.status5xx ? `  errors ${row.errors} 5xx ${row.status5xx}` : '')
		);
	}
})();

await new Promise((r) => setTimeout(r, MINUTES * 60_000));
stop = true;
await Promise.allSettled([...runs, meter]);
cleanup();

// ---- verdict ------------------------------------------------------------------------------------
// growth: the median of the last fifth against the median after the warm-up (second fifth)
const fifth = Math.max(1, Math.floor(samples.length / 5));
const med = (rows, k) =>
	pct(
		rows.map((r) => r[k]),
		50
	);
const early = samples.slice(fifth, 2 * fifth);
const late = samples.slice(-fifth);
const problems = [];
for (const k of ['panel', 'agent']) {
	const restarted = new Set(samples.map((r) => r[`${k}Pid`])).size > 1;
	if (restarted) problems.push(`${k} restarted during the run`);
	const grow = med(late, `${k}Rss`) - med(early, `${k}Rss`);
	// a few minutes measure the heap settling, not a leak: growth is judged on longer runs
	if (MINUTES >= GROWTH_MIN_MINUTES && grow > GROWTH_MB)
		problems.push(`${k} RSS grew ${grow.toFixed(1)} MB`);
	else if (grow > GROWTH_MB)
		console.log(`${k} RSS grew ${grow.toFixed(1)} MB (not judged under ${GROWTH_MIN_MINUTES} min)`);
	const fds = med(late, `${k}Fds`) - med(early, `${k}Fds`);
	if (fds > GROWTH_FDS) problems.push(`${k} file descriptors grew by ${fds}`);
}
const p95 = pct(
	samples.map((r) => r.p95),
	95
);
if (p95 > P95_MS) problems.push(`p95 ${p95} ms > ${P95_MS}`);
if (totals.status5xx > 0) problems.push(`${totals.status5xx} answers 5xx`);
if (totals.errors > 0) problems.push(`${totals.errors} requests failed`);
if (totals.unexpected > 0) problems.push(`${totals.unexpected} unexpected answers`);
const summary = {
	minutes: MINUTES,
	workers: WORKERS,
	streams: STREAMS,
	totals,
	p95,
	groups: groupSummary(groups),
	unexpected: Object.fromEntries(unexpected),
	problems,
	samples
};
if (OUT) writeFileSync(OUT, JSON.stringify(summary, null, 1));
console.log(
	`requests ${totals.requests} (${totals.limited} limited with 429), p95 of windows ${p95} ms`
);
for (const [g, v] of Object.entries(summary.groups))
	console.log(
		`  ${g.padEnd(9)} ${String(v.n).padStart(8)} req  p50 ${v.p50}  p95 ${v.p95}  p99 ${v.p99} ms  errors ${v.errorPct}%`
	);
for (const [k, n] of unexpected) console.log(`  ${n} × ${k}`);
if (problems.length) {
	console.error(`SOAK: failed: ${problems.join('; ')}`);
	process.exit(1);
}
console.log('SOAK: ok');
