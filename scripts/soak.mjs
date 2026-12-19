// Soak and load test of an installed panel: pages, REST API and event streams (fast, slow and
// abandoned readers) from many workers at once, for minutes or hours. Every 10 s it samples the
// panel's and the agent's memory (cgroup anon, main process RSS), open file descriptors and the
// request latency; at the end it fails when memory or descriptors kept growing, p95 passed its
// limit or the panel answered 5xx / dropped connections.
//   sudo node scripts/soak.mjs [--minutes 30] [--workers 20] [--streams 10] [--json out.json]
// It signs in with a session and an API key of its own, made in memory and written straight to the
// database, and removes both when it ends (also on Ctrl-C). Nothing on the server is changed.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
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
/** Limits: what "flat" and "fast" mean for this test. */
const P95_MS = 800;
const GROWTH_MB = 25;
const GROWTH_FDS = 20;

const env = readFileSync('/etc/atc-server/panel.env', 'utf8');
const envOf = (k, d) => new RegExp(`^${k}=(.*)$`, 'm').exec(env)?.[1]?.trim() || d;
const BASE = `http://${envOf('HOST', '127.0.0.1')}:${envOf('PORT', '3900')}`;
const DB_PATH = envOf('DATABASE_URL', '/var/lib/atc-server/panel.db');

// ---- credentials of its own ---------------------------------------------------------------------
const sha = (t) => createHash('sha256').update(t).digest('hex');
const db = new Database(DB_PATH, { timeout: 10_000 });
const admin = db.prepare(`select id from user order by id limit 1`).get();
if (!admin) throw new Error('no user to run as');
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
const unexpected = new Map();

async function timed(url, init, expect) {
	const t = performance.now();
	try {
		const res = await fetch(BASE + url, { ...init, redirect: 'manual' });
		await res.arrayBuffer();
		window.ms.push(performance.now() - t);
		window.n++;
		totals.requests++;
		if (res.status >= 500) {
			window.status5xx++;
			totals.status5xx++;
		}
		if (res.status === 429) totals.limited++;
		if (!expect.includes(res.status)) {
			totals.unexpected++;
			const k = `${init.method ?? 'GET'} ${url} ${res.status}`;
			unexpected.set(k, (unexpected.get(k) ?? 0) + 1);
		}
	} catch (e) {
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
		if (r < 0.5) await timed(pick(PAGES), { headers: cookie }, [200]);
		// one key may make 120 requests a minute: past it 429 is the right answer
		else if (r < 0.9) await timed(`/api/v1/${pick(API)}`, { headers: bearer }, [200, 429]);
		else if (r < 0.95)
			// an oversized body: refused while it streams in
			await timed(
				'/api/v1/containers/soak-no-such/restart',
				{
					method: 'POST',
					headers: { ...bearer, 'content-type': 'application/json' },
					body: 'x'.repeat(256 * 1024)
				},
				[413, 429]
			);
		else
			await timed('/api/v1/server', { headers: { authorization: 'Bearer atc_wrong' } }, [401, 429]);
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
		try {
			const res = await fetch(BASE + pick(STREAM_PATHS), { headers: cookie, signal: ac.signal });
			if (res.status !== 200) {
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
	if (grow > GROWTH_MB) problems.push(`${k} RSS grew ${grow.toFixed(1)} MB`);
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
	unexpected: Object.fromEntries(unexpected),
	problems,
	samples
};
if (OUT) writeFileSync(OUT, JSON.stringify(summary, null, 1));
console.log(
	`requests ${totals.requests} (${totals.limited} limited with 429), p95 of windows ${p95} ms`
);
for (const [k, n] of unexpected) console.log(`  ${n} × ${k}`);
if (problems.length) {
	console.error(`SOAK: failed: ${problems.join('; ')}`);
	process.exit(1);
}
console.log('SOAK: ok');
