// Soak and load test of an installed panel: pages, REST API and event streams (fast, slow and
// abandoned readers) from many workers at once, for minutes or hours. Every 10 s it samples the
// panel's and the agent's memory (cgroup anon, main process RSS), open file descriptors and the
// request latency, the database (size, WAL, read times) and the event loop delay of both
// processes; at the end it fails when memory or descriptors kept growing, the WAL, the reads, the
// event loop or p95 passed its limit, or the panel answered 5xx / dropped connections. Requests are counted per group (pages with
// a session, the REST API with a valid key, a wrong key, an oversized body, event streams), each with
// its p50/p95/p99 and error rate; a long run also writes one line per hour (--hourly file.jsonl).
//   sudo node scripts/soak.mjs [--minutes 30] [--workers 20] [--streams 10] [--json out.json]
//                              [--hourly out.jsonl] [--transfers 2] [--terminals 2]
// It signs in with a session and an API key of its own, made in memory and written straight to the
// database, and removes both when it ends (also on Ctrl-C). Nothing on the server is changed.
// --transfers: this many workers also upload a file and read it back, one in three of them slowly,
// and compare the two; the files live in a folder of their own that is removed at the end.
// --terminals: this many workers also open a root shell in the terminal, run a command and read its
// answer; every other time the connection is cut first and the shell picked up again. Each shell is
// ended before the next one; one cut off by Ctrl-C is left to the panel to end. The audit log notes
// every shell, as it does for a person: the one thing a run with this option leaves on the server.
// --temp-user: on a clean test machine without an account (CI), a throwaway user is made for the
// run and removed after it; never on a real server, where the setup wizard would be skipped.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { PROXY_HEADER, proxyToken } from '../server/client-address.mjs';
import { floorGrowth } from './lib/heap-floor.mjs';
import {
	appendFileSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { createRequire } from 'node:module';
import { createConnection } from 'node:net';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');

const arg = (name, fallback) => {
	const i = process.argv.indexOf(name);
	return i >= 0 ? process.argv[i + 1] : fallback;
};
const MINUTES = Number(arg('--minutes', '30'));
const WORKERS = Number(arg('--workers', '20'));
const STREAMS = Number(arg('--streams', '10'));
const TRANSFERS = Number(arg('--transfers', '0'));
const TERMINALS = Number(arg('--terminals', '0'));
const OUT = arg('--json', null);
const HOURLY = arg('--hourly', null);
/** The length of an --hourly record; shorter only to try the records out. */
const HOUR_S = Number(arg('--hour-seconds', '3600'));
/** Keys for the valid API traffic: each is held under the panel's 120 requests a minute per key. */
const API_KEYS = Number(arg('--api-keys', '40'));
/** Successful answers every page, API and stream path must reach for the run to count. */
const MIN_OK = Number(arg('--min-ok', '50'));
const MIN_OK_STREAM = Number(arg('--min-ok-stream', '5'));
/** One round of the scenarios; a shorter run is one round of its own length. */
const CYCLE_S = Math.min(Number(arg('--cycle-minutes', '10')), Number(arg('--minutes', '30'))) * 60;
const MB = 1024 * 1024;
/** Limits: what "flat" and "fast" mean for this test. */
const P95_MS = 800;
const GROWTH_MB = 25;
const GROWTH_FDS = 20;
const WAL_MB = 64;
const QUERY_MS = 200;
const LOOP_MS = 200;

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
const now = new Date();
const later = new Date(now.getTime() + (MINUTES + 30) * 60_000).toISOString();
db.prepare(
	`insert into session (id, user_id, created_at, last_seen_at, expires_at, ip, user_agent, sudo_until)
	 values (?, ?, ?, ?, ?, null, 'atc-soak', ?)`
).run(sha(sessionToken), admin.id, now.toISOString(), now.toISOString(), later, later);
const addKey = db.prepare(
	`insert into api_key (id, name, prefix, token_hash, scopes, allow_ips, expires_at, created_by, created_at)
	 values (?, 'soak', ?, ?, ?, null, ?, ?, ?)`
);
const keyIds = [];
function makeKey() {
	const token = `atc_${randomBytes(32).toString('base64url')}`;
	const id = randomUUID();
	addKey.run(
		id,
		token.slice(0, 10),
		sha(token),
		JSON.stringify(['server:read', 'sites:read', 'apps:read', 'docker:read', 'docker:write']),
		later,
		admin.id,
		now.toISOString()
	);
	keyIds.push(id);
	return token;
}
/** Valid API traffic: a pool of keys, each used at most every PER_KEY_MS (100 a minute). */
const PER_KEY_MS = 600;
const pool = Array.from({ length: API_KEYS }, () => ({ token: makeKey(), next: 0 }));
/** The abuse scenario's own key (oversized bodies), never one of the pool's. */
const abuseToken = makeKey();
let cleaned = false;
const cleanup = () => {
	if (cleaned) return;
	cleaned = true;
	db.prepare(`delete from session where id = ?`).run(sha(sessionToken));
	for (const id of keyIds) db.prepare(`delete from api_key where id = ?`).run(id);
	if (tempUser !== null) db.prepare(`delete from user where id = ?`).run(tempUser);
	db.close();
};
process.on('SIGINT', () => {
	stop = true;
	cleanup();
	process.exit(130);
});

// ---- load ---------------------------------------------------------------------------------------
// under both names: a panel on HTTPS reads the `__Host-` one, a panel on plain http the other
const cookie = {
	cookie: `atc_session=${sessionToken}; __Host-atc_session=${sessionToken}`,
	'user-agent': 'atc-soak'
};
/** Where the abuse comes from: another client address than the valid traffic's (like the proxy says). */
// the panel believes a forwarded address only with Caddy's token (server/client-address.mjs)
const VOUCH = (() => {
	const t = proxyToken(envOf('APP_KEY', ''));
	return t ? { [PROXY_HEADER]: t } : {};
})();
const ABUSER = { 'x-forwarded-for': '127.0.0.2', 'user-agent': 'atc-soak', ...VOUCH };
const VALID_FROM = { 'x-forwarded-for': '127.0.0.1', ...VOUCH };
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
// The live event centre is on every open page; the logs of the apps and containers there are, are
// added before the run starts (`logStreams`): each holds a watcher process in the agent, and none
// of them ran in any memory or load test (audit 2026-12-23).
const STREAM_PATHS = ['/api/stats/stream', '/api/journal/stream', '/api/live'];
/** The log streams of the apps and containers the server has (`logStreams`); none on an empty one. */
const LOG_STREAMS = [];

/**
 * Scenarios, one after another in every round:
 *   valid  pages, the REST API and streams only: their latencies are the panel's real speed;
 *   abuse  wrong keys and oversized bodies only, from another address: the limits must answer;
 *   mixed  both at once: the valid traffic must not feel the abuse (no 429, same latency).
 */
const SCENARIOS = [
	['valid', 0.6],
	['abuse', 0.2],
	['mixed', 0.2]
];
const startedAt = Date.now();
function scenarioNow() {
	const at = ((Date.now() - startedAt) / 1000) % CYCLE_S;
	let edge = 0;
	for (const [name, share] of SCENARIOS) {
		edge += share * CYCLE_S;
		if (at < edge) return name;
	}
	return SCENARIOS.at(-1)[0];
}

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
/** Groups are "<scenario>.<kind>" (valid.api, mixed.page, abuse.wrongKey…) and "stream". */
const groups = {};
let hourGroups = {};
const groupOf = (set, g) => (set[g] ??= histogram());
const groupSummary = (set) =>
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
const unexpected = new Map();
/** Successful answers per path of the valid traffic (pages, API, streams). */
const okByPath = new Map();
const countOk = (path) => okByPath.set(path, (okByPath.get(path) ?? 0) + 1);

/**
 * One request. A valid request's latency is recorded only when it succeeded, so a refusal can never
 * pass for speed; an abusive one is timed to its refusal.
 */
async function timed(group, url, init, expect, valid) {
	const t = performance.now();
	const fail = () => {
		groupOf(groups, group).failed++;
		groupOf(hourGroups, group).failed++;
	};
	const note = (k) => unexpected.set(k, (unexpected.get(k) ?? 0) + 1);
	try {
		const res = await fetch(BASE + url, { ...init, redirect: 'manual' });
		await res.arrayBuffer();
		const ms = performance.now() - t;
		window.n++;
		totals.requests++;
		if (res.status >= 500) {
			window.status5xx++;
			totals.status5xx++;
		}
		if (res.status === 429) totals.limited++;
		if (expect.includes(res.status)) {
			record(groupOf(groups, group), ms);
			record(groupOf(hourGroups, group), ms);
			if (valid) {
				window.ms.push(ms);
				countOk(url);
			}
		} else {
			groupOf(groups, group).n++;
			groupOf(hourGroups, group).n++;
			fail();
			totals.unexpected++;
			note(`${group} ${init.method ?? 'GET'} ${url} ${res.status}`);
		}
	} catch (e) {
		groupOf(groups, group).n++;
		groupOf(hourGroups, group).n++;
		fail();
		window.errors++;
		totals.errors++;
		note(`${group} ${url} ${e.cause?.code ?? e.message}`);
	}
}

const pick = (list) => list[Math.floor(Math.random() * list.length)];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The pool key that is free soonest, waiting for it: the per-key limit is never reached. */
async function apiKey() {
	let best = pool[0];
	for (const k of pool) if (k.next < best.next) best = k;
	const wait = best.next - Date.now();
	best.next = Math.max(Date.now(), best.next) + PER_KEY_MS;
	if (wait > 0) await sleep(wait);
	return best.token;
}

async function validRequest(scenario) {
	if (Math.random() < 0.55)
		await timed(
			`${scenario}.page`,
			pick(PAGES),
			{ headers: { ...cookie, ...VALID_FROM } },
			[200],
			true
		);
	else {
		const token = await apiKey();
		await timed(
			`${scenario}.api`,
			`/api/v1/${pick(API)}`,
			{ headers: { authorization: `Bearer ${token}`, 'user-agent': 'atc-soak', ...VALID_FROM } },
			[200],
			true
		);
	}
}

async function abusiveRequest(scenario) {
	if (Math.random() < 0.5)
		// an oversized body: refused while it streams in (its key may also be over its limit)
		await timed(
			`${scenario}.oversized`,
			'/api/v1/containers/soak-no-such/restart',
			{
				method: 'POST',
				headers: {
					...ABUSER,
					authorization: `Bearer ${abuseToken}`,
					'content-type': 'application/json'
				},
				body: 'x'.repeat(256 * 1024)
			},
			[413, 429],
			false
		);
	// a wrong key: 401 until the address is blocked, 429 after
	else
		await timed(
			`${scenario}.wrongKey`,
			'/api/v1/server',
			{ headers: { ...ABUSER, authorization: 'Bearer atc_wrong' } },
			[401, 429],
			false
		);
}

async function worker(i) {
	while (!stop) {
		const scenario = scenarioNow();
		if (scenario === 'valid') await validRequest(scenario);
		else if (scenario === 'abuse') await abusiveRequest(scenario);
		// mixed: every other worker abuses, the rest is valid traffic at the same time
		else if (i % 2 === 0) await abusiveRequest(scenario);
		else await validRequest(scenario);
		// a little think time, different per worker
		await sleep(20 + (i % 5) * 10);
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
			// half of the streams are logs where there are any: the three above stay often enough
			const path =
				LOG_STREAMS.length > 0 && Math.random() < 0.5 ? pick(LOG_STREAMS) : pick(STREAM_PATHS);
			const res = await fetch(BASE + path, {
				headers: { ...cookie, ...VALID_FROM },
				signal: ac.signal
			});
			// a stream is timed to its first answer: the headers
			const ms = performance.now() - t;
			record(groupOf(groups, 'stream'), ms);
			record(groupOf(hourGroups, 'stream'), ms);
			if (res.status === 200) countOk(path);
			if (res.status !== 200) {
				groupOf(groups, 'stream').failed++;
				groupOf(hourGroups, 'stream').failed++;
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

/**
 * File transfers through the panel and the agent, larger than one piece of either: a chunk over the
 * frame limit once closed the connection every other request shares, and nothing here uploaded.
 */
const TRANSFER_BYTES = 6 * MB + 123;
const transferDir = TRANSFERS > 0 ? mkdtempSync('/var/tmp/atc-soak-') : null;
process.on('exit', () => transferDir && rmSync(transferDir, { recursive: true, force: true }));
const transfers = { done: 0, failed: 0 };
async function transferer(i) {
	const path = encodeURIComponent(`${transferDir}/${i}.bin`);
	const headers = { ...cookie, ...VALID_FROM, origin: envOf('ORIGIN', BASE) };
	for (let n = 0; !stop; n++) {
		const body = randomBytes(TRANSFER_BYTES);
		try {
			const up = await fetch(`${BASE}/api/files/upload?path=${path}&overwrite=1`, {
				method: 'PUT',
				headers,
				body
			});
			await up.arrayBuffer();
			if (!up.ok) throw new Error(`upload ${up.status}`);
			const down = await fetch(`${BASE}/api/files/download?path=${path}`, { headers });
			if (!down.ok) throw new Error(`download ${down.status}`);
			const hash = createHash('sha256');
			for await (const piece of down.body) {
				hash.update(piece);
				if (n % 3 === 2) await sleep(20);
			}
			if (hash.digest('hex') !== sha(body)) throw new Error('the file came back different');
			transfers.done++;
		} catch (e) {
			transfers.failed++;
			unexpected.set(`transfer ${e.message}`, (unexpected.get(`transfer ${e.message}`) ?? 0) + 1);
		}
		await sleep(500);
	}
}

/**
 * The terminal: a shell is opened over the WebSocket, answers a command, and is ended. Every other
 * time the connection is cut without a word and the shell taken up again, as a phone that lost its
 * network does. Its processes and buffers live in the agent: none of this ran in any memory or load
 * test (audit 2026-12-23), and a shell that stays behind shows in the agent's child processes.
 */
const terminals = { done: 0, failed: 0 };
function terminalSocket(session) {
	const { WebSocket } = require('ws');
	const at = BASE.replace(/^http/, 'ws') + '/ws/terminal';
	return new WebSocket(session ? `${at}?session=${encodeURIComponent(session)}` : at, {
		headers: { ...cookie, ...VALID_FROM, origin: envOf('ORIGIN', BASE) },
		handshakeTimeout: 15_000
	});
}
/** Waits on a terminal connection for the frame `wanted` says yes to; the other frames go to `seen`. */
function frameOf(ws, wanted, seen = () => {}, ms = 20_000) {
	return new Promise((done, fail) => {
		const end = (fn, v) => {
			clearTimeout(timer);
			ws.off('message', onMessage);
			ws.off('close', onClose);
			ws.off('error', onError);
			fn(v);
		};
		const timer = setTimeout(() => end(fail, new Error('no answer from the terminal')), ms);
		const onMessage = (data) => {
			let frame;
			try {
				frame = JSON.parse(String(data));
			} catch {
				return;
			}
			seen(frame);
			if (frame.t === 'err') end(fail, new Error(`terminal: ${frame.m}`));
			else if (wanted(frame)) end(done, frame);
		};
		const onClose = () => end(fail, new Error('the terminal connection closed'));
		const onError = (e) => end(fail, e);
		ws.on('message', onMessage);
		ws.on('close', onClose);
		ws.on('error', onError);
	});
}
async function terminaler(i) {
	for (let n = 0; !stop; n++) {
		let ws;
		try {
			ws = terminalSocket();
			await new Promise((ok, no) => ws.once('open', ok).once('error', no));
			ws.send(JSON.stringify({ t: 'open', cols: 80, rows: 24 }));
			const { id } = await frameOf(ws, (f) => f.t === 'opened');
			if ((n + i) % 2 === 1) {
				// cut, not closed: the shell goes on without anybody reading it
				ws.terminate();
				await sleep(300);
				ws = terminalSocket(id);
				await frameOf(ws, (f) => f.t === 'opened');
			}
			let text = '';
			const answered = frameOf(
				ws,
				() => text.includes('soak-42-end'),
				(f) => f.t === 'out' && (text += Buffer.from(f.d, 'base64').toString('utf8'))
			);
			// (the sum is worked out by the shell: the typed line itself does not hold the answer)
			ws.send(
				JSON.stringify({ t: 'in', d: Buffer.from('echo soak-$((6*7))-end\n').toString('base64') })
			);
			await answered;
			const ended = frameOf(ws, (f) => f.t === 'exit').catch(() => null);
			ws.send(JSON.stringify({ t: 'close' }));
			await ended;
			terminals.done++;
		} catch (e) {
			terminals.failed++;
			unexpected.set(`terminal ${e.message}`, (unexpected.get(`terminal ${e.message}`) ?? 0) + 1);
		} finally {
			ws?.terminate();
		}
		await sleep(3000);
	}
}

// ---- measurements -------------------------------------------------------------------------------
/** The agent's own numbers through its socket (agent.ping): a leak grows the heap, warm-up only the RSS. */
const AGENT_SOCKET = envOf('AGENT_SOCKET', '/run/atc-server/agent.sock');
function agentUsage() {
	return new Promise((done) => {
		const sock = createConnection(AGENT_SOCKET);
		let buf = '';
		const end = (v) => {
			sock.destroy();
			done(v);
		};
		const timer = setTimeout(() => end({}), 3000);
		sock.on('error', () => end({}));
		sock.on('data', (d) => {
			buf += d;
			const line = buf.split('\n')[0];
			if (!buf.includes('\n')) return;
			clearTimeout(timer);
			try {
				end(JSON.parse(line)?.result?.usage ?? {});
			} catch {
				end({});
			}
		});
		sock.on('connect', () =>
			sock.write(JSON.stringify({ id: 'soak', op: 'agent.ping', params: {} }) + '\n')
		);
	});
}
/** The panel's own numbers (event loop delay over the last minute); only answered on loopback. */
const panelUsage = () =>
	fetch(`${BASE}/api/health?usage=1`, { signal: AbortSignal.timeout(5000) })
		.then((r) => r.json())
		.then((r) => r.usage ?? {})
		.catch(() => ({}));
const sizeOf = (path) => {
	try {
		return statSync(path).size;
	} catch {
		return 0;
	}
};
/**
 * The database as the panel meets it: file and write-ahead log size, and how long the reads of the
 * busiest pages take on a connection of its own (the slowest of them counts).
 */
const PROBES = [
	db.prepare(`select * from metric_sample where bucket = '1m' order by at desc limit 1440`),
	db.prepare(`select * from notification_event order by fired_at desc limit 50`),
	db.prepare(`select * from audit_log order by id desc limit 50`),
	db.prepare(`select kind, target, max(at) from usage_sample where bucket = '1m' group by 1, 2`)
];
function database() {
	let slowest = 0;
	for (const q of PROBES) {
		const t = performance.now();
		q.all();
		slowest = Math.max(slowest, performance.now() - t);
	}
	return {
		dbMb: Math.round((sizeOf(DB_PATH) / MB) * 10) / 10,
		walMb: Math.round((sizeOf(`${DB_PATH}-wal`) / MB) * 10) / 10,
		queryMs: Math.round(slowest * 10) / 10
	};
}
const UNITS = { panel: 'atc-panel', agent: 'atc-agent' };
const cg = (u) => `/sys/fs/cgroup/system.slice/${u}.service`;
const field = (text, key) => Number(new RegExp(`^${key} (\\d+)$`, 'm').exec(text)?.[1] ?? NaN);
const pidOf = (u) =>
	Number(
		readFileSync(`${cg(u)}/cgroup.procs`, 'utf8')
			.trim()
			.split('\n')[0]
	);
/** How many child processes a process has now. */
function childrenOf(pid) {
	try {
		return readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8')
			.trim()
			.split(/\s+/)
			.filter(Boolean).length;
	} catch {
		return 0;
	}
}
/** More child processes at the end than after the warm-up: streams come and go, watchers must too. */
const GROWTH_CHILDREN = 4;

/** The log streams of up to three apps and three containers the server has, asked through the API. */
async function logStreams() {
	const ids = async (what) => {
		try {
			const r = await fetch(`${BASE}/api/v1/${what}?limit=3`, {
				headers: { authorization: `Bearer ${await apiKey()}`, ...VALID_FROM }
			});
			const body = await r.json();
			const list = Array.isArray(body) ? body : (body.items ?? body.data ?? []);
			return list.map((x) => x.id).filter((id) => typeof id === 'string');
		} catch {
			return [];
		}
	};
	return [
		...(await ids('apps')).map((id) => `/api/apps/${encodeURIComponent(id)}/logs/stream`),
		...(await ids('containers')).map((id) => `/api/docker/${encodeURIComponent(id)}/logs/stream`)
	];
}

function sample() {
	const out = {};
	for (const [k, u] of Object.entries(UNITS)) {
		const pid = pidOf(u);
		const status = readFileSync(`/proc/${pid}/status`, 'utf8');
		out[k] = {
			anonMb: field(readFileSync(`${cg(u)}/memory.stat`, 'utf8'), 'anon') / MB,
			rssMb: Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] ?? NaN) / 1024,
			fds: readdirSync(`/proc/${pid}/fd`).length,
			// the processes it started and has not let go of: a log watcher that outlives its stream
			children: childrenOf(pid),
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
const started = startedAt;
LOG_STREAMS.push(...(await logStreams()));
const runs = [
	...Array.from({ length: WORKERS }, (_, i) => worker(i)),
	...Array.from({ length: STREAMS }, (_, i) => streamer(i)),
	...Array.from({ length: TRANSFERS }, (_, i) => transferer(i)),
	...Array.from({ length: TERMINALS }, (_, i) => terminaler(i))
];
const meter = (async () => {
	while (!stop) {
		await new Promise((r) => setTimeout(r, 10_000));
		const s = sample();
		const [agentSelf, panelSelf] = await Promise.all([agentUsage(), panelUsage()]);
		const agentHeap = (agentSelf.heapUsedBytes ?? NaN) / MB;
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
					[`${k}Children`, v.children],
					[`${k}Pid`, v.pid]
				])
			),
			agentHeap: Math.round(agentHeap * 10) / 10,
			...database(),
			panelLoopP99: panelSelf.loopDelayP99Ms ?? null,
			panelLoopMax: panelSelf.loopDelayMaxMs ?? null,
			agentLoopP99: agentSelf.loopDelayP99Ms ?? null
		};
		samples.push(row);
		if (HOURLY && row.t >= (hoursWritten + 1) * HOUR_S) {
			hoursWritten++;
			const hour = {
				hour: hoursWritten,
				at: new Date().toISOString(),
				panelRss: row.panelRss,
				agentRss: row.agentRss,
				agentHeap: row.agentHeap,
				panelFds: row.panelFds,
				agentFds: row.agentFds,
				dbMb: row.dbMb,
				walMb: row.walMb,
				queryMs: row.queryMs,
				panelLoopP99: row.panelLoopP99,
				agentLoopP99: row.agentLoopP99,
				groups: groupSummary(hourGroups)
			};
			hourGroups = {};
			appendFileSync(HOURLY, JSON.stringify(hour) + '\n');
		}
		console.log(
			`${String(row.t).padStart(5)}s ${String(row.rps).padStart(4)} req/s p50 ${row.p50} p95 ${row.p95} ms` +
				`  panel ${row.panelRss} MB ${row.panelFds} fd  agent ${row.agentRss} MB (heap ${row.agentHeap}) ${row.agentFds} fd` +
				`  db ${row.dbMb} MB wal ${row.walMb} MB query ${row.queryMs} ms loop p99 ${row.panelLoopP99 ?? '-'}/${row.agentLoopP99 ?? '-'} ms` +
				(row.errors || row.status5xx ? `  errors ${row.errors} 5xx ${row.status5xx}` : '')
		);
	}
})();

await new Promise((r) => setTimeout(r, MINUTES * 60_000));
stop = true;
await Promise.allSettled([...runs, meter]);
cleanup();

// ---- verdict ------------------------------------------------------------------------------------
// growth: the median of the last fifth against the median just after the warm-up. Heaps and
// allocators grow to their working size in the first minutes (CI: the agent's RSS rose 29 MB in a
// 5-minute run and then stayed flat); what grows after that is what counts.
const WARMUP_S = 180;
const fifth = Math.max(1, Math.floor(samples.length / 5));
const med = (rows, k) =>
	pct(
		rows.map((r) => r[k]).filter((v) => Number.isFinite(v)),
		50
	);
const warm = samples.filter((r) => r.t > Math.min(WARMUP_S, (MINUTES * 60) / 2));
const early = warm.slice(0, Math.max(1, Math.floor(warm.length / 4)));
const late = samples.slice(-fifth);
const problems = [];
/**
 * What went wrong, each with its kind: `budget` (slower or larger than allowed: measured all the
 * same) or `failure` (the service failed, or a protection did not answer). A comparison of versions
 * fails on failures only (scripts/perf-verdict.mjs).
 */
const findings = [];
const problem = (kind, code, text) => {
	findings.push({ kind, code, text });
	problems.push(text);
};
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
if (transfers.failed > 0 || (TRANSFERS > 0 && transfers.done === 0))
	problem(
		'failure',
		'transfers',
		`${transfers.failed} file transfers failed, ${transfers.done} done`
	);
if (terminals.failed > 0 || (TERMINALS > 0 && terminals.done === 0))
	problem('failure', 'terminals', `${terminals.failed} terminals failed, ${terminals.done} done`);
// every path of the valid traffic answered often enough to be measured
// (the logs together: which app or container a stream took is chance)
const logsOk = LOG_STREAMS.reduce((n, path) => n + (okByPath.get(path) ?? 0), 0);
if (LOG_STREAMS.length > 0 && STREAMS > 0 && logsOk < MIN_OK_STREAM)
	problem(
		'failure',
		'missing-answers',
		`log streams: ${logsOk} successful answers < ${MIN_OK_STREAM}`
	);
for (const path of [...PAGES, ...API.map((p) => `/api/v1/${p}`), ...STREAM_PATHS]) {
	const want = STREAM_PATHS.includes(path) ? MIN_OK_STREAM : MIN_OK;
	const got = okByPath.get(path) ?? 0;
	if (got < want)
		problem('failure', 'missing-answers', `${path}: ${got} successful answers < ${want}`);
}
// the limits answered the abuse: a wrong key from one address ends in 429
if ((groups['abuse.wrongKey']?.n ?? 0) > 50 && totals.limited === 0)
	problem('failure', 'no-rate-limit', 'no 429 for the wrong keys');
const summary = {
	minutes: MINUTES,
	workers: WORKERS,
	streams: STREAMS,
	transfers,
	terminals,
	totals,
	p95,
	database: { walMaxMb: walMax, queryP95Ms: queryP95, dbMb: samples.at(-1)?.dbMb ?? 0 },
	loop,
	groups: groupSummary(groups),
	unexpected: Object.fromEntries(unexpected),
	okByPath: Object.fromEntries(okByPath),
	problems,
	findings,
	samples
};
if (OUT) writeFileSync(OUT, JSON.stringify(summary, null, 1));
console.log(
	`requests ${totals.requests} (${totals.limited} limited with 429), p95 of windows ${p95} ms`
);
for (const [g, v] of Object.entries(summary.groups))
	console.log(
		`  ${g.padEnd(16)} ${String(v.n).padStart(8)} req  p50 ${v.p50}  p95 ${v.p95}  p99 ${v.p99} ms  errors ${v.errorPct}%`
	);
for (const [k, n] of unexpected) console.log(`  ${n} × ${k}`);
if (problems.length) {
	console.error(`SOAK: failed: ${problems.join('; ')}`);
	process.exit(1);
}
console.log('SOAK: ok');
