// Uptime monitoring: every site (through its own domain, as a visitor reaches it) and every app
// (on its local port, past the proxy) is requested on a schedule. Two failures in a row mark the
// target down and fire a notification; the first success marks it up again and resolves it. Each
// check is kept as a sample for the response time chart and the uptime percentages (30 days).
import { randomUUID } from 'node:crypto';
import { and, eq, gte, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { listApps, type AppRow } from '#lib/server/apps.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { uptimeCheck, uptimeSample } from '#lib/server/db/schema.js';
import { fire, resolve } from '#lib/server/notify/events.js';
import { safeFetch } from '#lib/server/notify/safe-fetch.js';
import { listSites, parseDomains, type SiteRow } from '#lib/server/sites.js';
import {
	UPTIME_DOWN_AFTER,
	UPTIME_INTERVALS,
	UPTIME_RANGES,
	type UptimeRange,
	type UptimeState
} from '#lib/uptime.js';

export type UptimeCheckRow = typeof uptimeCheck.$inferSelect;
export type ProbeResult = { ok: boolean; status: number | null; ms: number; error: string | null };
export type Prober = (check: UptimeCheckRow) => Promise<ProbeResult>;

/** Failures in a row before a target counts as down (one lost request is not an outage). */
/** Samples older than this are removed. */
export const KEEP_DAYS = 30;
/** Checks run side by side at most this many at once. */
const PARALLEL = 6;
/** A keyword is searched in the first part of the page only. */
const KEYWORD_BYTES = 512 * 1024;

const fake = () => process.env.ATC_E2E_FAKE_STATS === '1';
export const checkId = (kind: 'site' | 'app', id: string) => `${kind}:${id}`;

// ---- targets -------------------------------------------------------------------------------------

/** The address a visitor opens: the first domain, https unless the site serves plain http. */
export const siteUrl = (row: Pick<SiteRow, 'domains' | 'tls'>): string =>
	`${row.tls === 'none' ? 'http' : 'https'}://${parseDomains(row)[0] ?? 'localhost'}/`;

/** The app's own port on this server; the health path when it has one. */
export const appUrl = (row: Pick<AppRow, 'port' | 'healthPath'>): string =>
	`http://127.0.0.1:${row.port}${row.healthPath ?? '/'}`;

/** Where a site or an app is reached now, and whether it is on; null when it is gone. */
/** The sites and apps by id, read once for a whole pass over the checks. */
type Targets = { sites: Map<string, SiteRow>; apps: Map<string, AppRow> };
const loadTargets = (db: Db): Targets => ({
	sites: new Map(listSites(db).map((s) => [s.id, s])),
	apps: new Map(listApps(db).map((a) => [a.id, a]))
});

function targetNow(
	row: Pick<UptimeCheckRow, 'targetKind' | 'targetId'>,
	db: Db,
	targets: Targets = loadTargets(db)
): { url: string; on: boolean; name: string } | null {
	if (row.targetKind === 'site') {
		const s = row.targetId ? targets.sites.get(row.targetId) : undefined;
		return s ? { url: siteUrl(s), on: s.enabled, name: s.name } : null;
	}
	if (row.targetKind === 'app') {
		const a = row.targetId ? targets.apps.get(row.targetId) : undefined;
		return a ? { url: appUrl(a), on: true, name: a.name } : null;
	}
	return null;
}

/**
 * Checks are added by the user (none on their own). Each sync keeps a site's or app's check in step
 * with its target: removed with it, its address following the target unless the user set one, and
 * not run while the site is not published. An address check is left as it is.
 */
export function syncChecks(db: Db = getDb()): void {
	const targets = loadTargets(db);
	for (const row of listChecks(db)) {
		if (row.targetKind === 'url') continue;
		const t = targetNow(row, db, targets);
		if (!t) {
			db.delete(uptimeCheck).where(eq(uptimeCheck.id, row.id)).run();
			if (row.state === 'down')
				resolve('site.down', row.id, { title: `${row.name || row.url} was removed` }, { db });
			continue;
		}
		const id = row.id;
		// the address follows the target (a new domain, port or https) unless the user set it; a
		// user's address that no longer belongs to the target (domain removed, port changed) too
		const follow = !row.urlCustom || urlProblem(row, row.url, db, targets) !== null;
		const url = follow ? t.url : row.url;
		const urlCustom = follow ? false : row.urlCustom;
		if (url === row.url && t.on === row.targetOn && urlCustom === row.urlCustom) continue;
		// another address or a target switched off: the old state says nothing about it any more
		const reset = url !== row.url || !t.on;
		db.update(uptimeCheck)
			.set({
				url,
				urlCustom,
				targetOn: t.on,
				...(reset ? { state: 'unknown' as const, failures: 0, since: null } : {})
			})
			.where(eq(uptimeCheck.id, id))
			.run();
		if (reset && row.state === 'down')
			resolve(
				'site.down',
				id,
				{
					title: t.on
						? `${t.url} is now checked instead of ${row.url}`
						: `${row.url} is not published`
				},
				{ db }
			);
	}
}

export const listChecks = (db: Db = getDb()): UptimeCheckRow[] =>
	db.select().from(uptimeCheck).all();

export const getCheck = (id: string, db: Db = getDb()): UptimeCheckRow | undefined =>
	db.select().from(uptimeCheck).where(eq(uptimeCheck.id, id)).get();

// ---- settings ------------------------------------------------------------------------------------

const checkFields = {
	name: z.string().trim().max(80),
	/** Empty for a site or an app: its own address. */
	url: z.string().trim().max(500),
	interval: z.coerce
		.number()
		.int()
		.refine((v) => (UPTIME_INTERVALS as readonly number[]).includes(v)),
	downAfter: z.coerce
		.number()
		.int()
		.refine((v) => (UPTIME_DOWN_AFTER as readonly number[]).includes(v)),
	timeout: z.coerce.number().int().min(1).max(30),
	expectStatus: z
		.union([z.literal(''), z.coerce.number().int().min(100).max(599)])
		.transform((v) => (v === '' ? null : v)),
	keyword: z
		.string()
		.trim()
		.max(200)
		.transform((v) => v || null)
};
export const checkInput = z.object({ id: z.string().max(140), ...checkFields }).strict();
export type CheckInput = z.infer<typeof checkInput>;
/** A new check: what it watches, then the same settings as an edit. */
export const newCheckInput = z
	.object({
		kind: z.enum(['site', 'app', 'url']),
		/** The site's or app's id; empty for an address. */
		target: z.string().max(140).default(''),
		...checkFields
	})
	.strict();
export type NewCheckInput = z.infer<typeof newCheckInput>;

/**
 * Why an address cannot be checked for this target, or null. A site is only ever requested on one
 * of its own domains and an app only on its own port: the check cannot be pointed at another
 * server or at an internal service (the address list is the allowlist).
 */
export function urlProblem(
	check: Pick<UptimeCheckRow, 'targetKind' | 'targetId'>,
	url: string,
	db: Db = getDb(),
	targets: Targets = loadTargets(db)
): 'invalid' | 'host' | null {
	let u: URL;
	try {
		u = new URL(url);
	} catch {
		return 'invalid';
	}
	if (!/^https?:$/.test(u.protocol) || u.username || u.password) return 'invalid';
	// any address: whether it is public is checked on every request (private ones are refused)
	if (check.targetKind === 'url') return null;
	if (check.targetKind === 'site') {
		const site = check.targetId ? targets.sites.get(check.targetId) : undefined;
		return site && parseDomains(site).includes(u.hostname.toLowerCase()) ? null : 'host';
	}
	const app = check.targetId ? targets.apps.get(check.targetId) : undefined;
	return app && u.protocol === 'http:' && u.hostname === '127.0.0.1' && u.port === String(app.port)
		? null
		: 'host';
}

/** The address a check uses when the user has not set one. */
const autoUrl = (row: Pick<UptimeCheckRow, 'targetKind' | 'targetId'>, db: Db): string | null =>
	targetNow(row, db)?.url ?? null;

/** Why a new check cannot be added, or null. */
export function newCheckProblem(
	input: NewCheckInput,
	db: Db = getDb()
): 'target' | 'invalid' | 'host' | null {
	const target = { targetKind: input.kind, targetId: input.kind === 'url' ? '' : input.target };
	if (input.kind !== 'url' && !targetNow(target, db)) return 'target';
	if (input.kind === 'url' && !input.url) return 'invalid';
	return input.url ? urlProblem(target, input.url, db) : null;
}

/** Adds a check (call `newCheckProblem` first); returns its id. */
export function createCheck(input: NewCheckInput, db: Db = getDb(), now = new Date()): string {
	const targetId = input.kind === 'url' ? '' : input.target;
	const t = targetNow({ targetKind: input.kind, targetId }, db);
	const url = input.url || t?.url || '';
	const id = randomUUID();
	db.insert(uptimeCheck)
		.values({
			id,
			targetKind: input.kind,
			targetId,
			name: input.name || t?.name || hostOf(url),
			url,
			urlCustom: t ? url !== t.url : false,
			targetOn: t?.on ?? true,
			intervalMin: input.interval,
			downAfter: input.downAfter,
			timeoutMs: input.timeout * 1000,
			expectStatus: input.expectStatus,
			keyword: input.keyword,
			createdAt: now.toISOString()
		})
		.run();
	return id;
}

const hostOf = (url: string): string => {
	try {
		return new URL(url).host;
	} catch {
		return url;
	}
};

/** Removes a check and its history; an open "not responding" alert is resolved. */
export function deleteCheck(id: string, db: Db = getDb()): boolean {
	const row = getCheck(id, db);
	if (!row) return false;
	db.delete(uptimeCheck).where(eq(uptimeCheck.id, id)).run();
	if (row.state === 'down')
		resolve('site.down', id, { title: `Monitoring of ${row.url} was removed` }, { db });
	return true;
}

export function updateCheck(input: CheckInput, db: Db = getDb()): void {
	const row = getCheck(input.id, db);
	if (!row) return;
	const auto = autoUrl(row, db);
	// an emptied address goes back to the target's own
	const url = input.url || auto || row.url;
	db.update(uptimeCheck)
		.set({
			name: input.name || row.name,
			url,
			urlCustom: auto !== null && url !== auto,
			...(url !== row.url ? { state: 'unknown' as const, failures: 0, since: null } : {}),
			intervalMin: input.interval,
			downAfter: input.downAfter,
			timeoutMs: input.timeout * 1000,
			expectStatus: input.expectStatus,
			keyword: input.keyword
		})
		.where(eq(uptimeCheck.id, input.id))
		.run();
}

/** Turning a check off forgets its state, so a stale "down" does not stay open. */
export function setCheckEnabled(id: string, on: boolean, db: Db = getDb()): void {
	const row = getCheck(id, db);
	if (!row) return;
	db.update(uptimeCheck)
		.set(on ? { enabled: true } : { enabled: false, state: 'unknown', failures: 0, since: null })
		.where(eq(uptimeCheck.id, id))
		.run();
	if (!on && row.state === 'down')
		resolve('site.down', id, { title: `Monitoring of ${row.url} was turned off` }, { db });
}

// ---- probing -------------------------------------------------------------------------------------

/**
 * Whether a response answers the check: exactly the expected status, or without one any answer
 * below 500 (a 404 at the root of an API or a 401 of a protected site still means it is up).
 */
export function judge(
	check: Pick<UptimeCheckRow, 'expectStatus' | 'keyword'>,
	status: number,
	body: string,
	location: string | null = null
): string | null {
	const statusOk = check.expectStatus === null ? status < 500 : status === check.expectStatus;
	if (!statusOk) return `HTTP ${status}`;
	// the keyword is on the page the redirect leads to, which is not fetched: say so instead of
	// "keyword not found"
	if (check.keyword && status >= 300 && status < 400)
		return `HTTP ${status} redirect to ${location ?? '?'}; point the check at the final address to look for the keyword`;
	if (check.keyword && !body.includes(check.keyword)) return 'keyword not found';
	return null;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

export const realProbe: Prober = async (check) => {
	const started = performance.now();
	const ms = () => Math.round(performance.now() - started);
	try {
		// sites: their own domain (checked against the site's domain list when saved), which may resolve
		// to this server's LAN address; apps: loopback on their own port
		const res = await safeFetch(
			check.url,
			{
				method: 'GET',
				timeoutMs: check.timeoutMs,
				maxBytes: check.keyword ? KEYWORD_BYTES : 1024,
				headers: { accept: 'text/html,*/*' },
				// a site that redirects (http → https, / → /login) is up: judge the 3xx, do not follow it
				redirects: 'return'
			},
			// a site or an app of this server may resolve to its LAN address; any other address must
			// be public (no checks against internal services)
			{ allowHttp: true, allowPrivate: check.targetKind !== 'url' }
		);
		const problem = judge(check, res.status, res.text, res.headers.get('location'));
		return { ok: problem === null, status: res.status, ms: ms(), error: problem };
	} catch (e) {
		return { ok: false, status: null, ms: ms(), error: errText(e) };
	}
};

/** E2E: no domain resolves; a host starting with `down` answers 503, everything else 200. */
const fakeProbe: Prober = (check) => {
	const status = /^https?:\/\/down/.test(check.url) ? 503 : 200;
	const problem = judge(check, status, '');
	return Promise.resolve({
		ok: problem === null,
		status,
		ms: 40 + (check.url.length % 60),
		error: problem
	});
};

export const defaultProber: Prober = (check) => (fake() ? fakeProbe(check) : realProbe(check));

/** Next state from the previous one and a result: down only after the check's failures in a row. */
export function nextState(
	prev: Pick<UptimeCheckRow, 'state' | 'failures' | 'downAfter'>,
	ok: boolean
): { state: UptimeState; failures: number } {
	if (ok) return { state: 'up', failures: 0 };
	const failures = prev.failures + 1;
	return { state: failures >= prev.downAfter ? 'down' : prev.state, failures };
}

/** The name the notification uses: the site's or app's name. */
function targetName(row: UptimeCheckRow, db: Db): string {
	return row.name || targetNow(row, db)?.name || hostOf(row.url);
}

/** Checks being run now: the minute task and "check now" share one run instead of racing. */
const inFlight = new Map<string, Promise<ProbeResult>>();

/** Everything a probe's answer depends on: a result taken with other settings is not recorded. */
export const probeSettings = (
	c: Pick<
		UptimeCheckRow,
		'url' | 'targetKind' | 'expectStatus' | 'keyword' | 'timeoutMs' | 'enabled' | 'targetOn'
	>
): string =>
	JSON.stringify([
		c.url,
		c.targetKind,
		c.expectStatus,
		c.keyword,
		c.timeoutMs,
		c.enabled,
		c.targetOn
	]);

/**
 * Runs one check, stores the sample and the new state, and notifies on a change. A check that is
 * already running is not started again: the caller gets that run's result.
 */
export function runCheck(
	row: UptimeCheckRow,
	prober: Prober = defaultProber,
	db: Db = getDb(),
	now: () => Date = () => new Date()
): Promise<ProbeResult> {
	// a probe with the same settings already going is shared; after a change a new one starts
	const key = `${row.id}\n${probeSettings(row)}`;
	const running = inFlight.get(key);
	if (running) return running;
	const run = probeAndStore(row, prober, db, now).finally(() => inFlight.delete(key));
	inFlight.set(key, run);
	return run;
}

async function probeAndStore(
	start: UptimeCheckRow,
	prober: Prober,
	db: Db,
	now: () => Date
): Promise<ProbeResult> {
	const result = await prober(start);
	// the state is taken after the probe: a sync or a settings change during it is not overwritten
	const row = getCheck(start.id, db);
	if (!row) return result;
	if (!row.enabled || !row.targetOn || probeSettings(row) !== probeSettings(start)) return result;
	const at = now().toISOString();
	const next = nextState(row, result.ok);
	const changed = next.state !== row.state;
	db.insert(uptimeSample)
		.values({ checkId: row.id, at, ok: result.ok, ms: result.ms, status: result.status })
		.run();
	db.update(uptimeCheck)
		.set({
			state: next.state,
			failures: next.failures,
			since: changed ? at : row.since,
			lastAt: at,
			lastStatus: result.status,
			lastMs: result.ms,
			lastError: result.error
		})
		.where(eq(uptimeCheck.id, row.id))
		.run();
	const name = targetName(row, db);
	if (changed && next.state === 'down')
		fire(
			'site.down',
			row.id,
			{
				severity: 'critical',
				title: `${name} is not responding`,
				body: `${row.url}: ${result.error ?? 'no answer'}`,
				data: { url: row.url, status: result.status, error: result.error }
			},
			{ db }
		);
	else if (changed && next.state === 'up' && row.state === 'down')
		resolve('site.down', row.id, { title: `${name} is responding again` }, { db });
	return result;
}

/** Whether a check is due at `now`: never ran, or its interval passed (a few seconds of slack). */
export const isDue = (
	row: Pick<UptimeCheckRow, 'enabled' | 'targetOn' | 'lastAt' | 'intervalMin'>,
	now: Date
): boolean =>
	row.enabled &&
	row.targetOn &&
	(row.lastAt === null ||
		now.getTime() - Date.parse(row.lastAt) >= row.intervalMin * 60_000 - 5_000);

/** The minute task: runs every due check, a few at a time; removes old samples once an hour. */
export async function runDueChecks(
	prober: Prober = defaultProber,
	db: Db = getDb(),
	now = new Date()
): Promise<number> {
	syncChecks(db);
	const due = listChecks(db).filter((r) => isDue(r, now));
	for (let i = 0; i < due.length; i += PARALLEL)
		await Promise.all(due.slice(i, i + PARALLEL).map((r) => runCheck(r, prober, db)));
	if (now.getMinutes() === 7) pruneSamples(db, now);
	return due.length;
}

export function pruneSamples(db: Db = getDb(), now = new Date()): void {
	const cutoff = new Date(now.getTime() - KEEP_DAYS * 86_400_000).toISOString();
	db.delete(uptimeSample).where(lt(uptimeSample.at, cutoff)).run();
}

// ---- reading -------------------------------------------------------------------------------------

const RANGE_MS: Record<UptimeRange, number> = {
	'24h': 86_400_000,
	'7d': 7 * 86_400_000,
	'30d': 30 * 86_400_000
};
/** Chart buckets: 5 minutes for a day, an hour for a week, 6 hours for a month. */
const BUCKET_MS: Record<UptimeRange, number> = {
	'24h': 300_000,
	'7d': 3_600_000,
	'30d': 21_600_000
};

/** Share of successful checks in each range, null when there was no check in it. */
export function uptimePercents(
	db: Db = getDb(),
	now = new Date()
): Map<string, Record<UptimeRange, number | null>> {
	const out = new Map<string, Record<UptimeRange, number | null>>();
	for (const range of UPTIME_RANGES) {
		const since = new Date(now.getTime() - RANGE_MS[range]).toISOString();
		const rows = db
			.select({
				checkId: uptimeSample.checkId,
				total: sql<number>`count(*)`,
				ok: sql<number>`sum(${uptimeSample.ok})`
			})
			.from(uptimeSample)
			.where(gte(uptimeSample.at, since))
			.groupBy(uptimeSample.checkId)
			.all();
		for (const r of rows) {
			const entry = out.get(r.checkId) ?? { '24h': null, '7d': null, '30d': null };
			entry[range] = r.total > 0 ? Math.round((r.ok / r.total) * 10_000) / 100 : null;
			out.set(r.checkId, entry);
		}
	}
	return out;
}

export type UptimePoint = { at: string; ms: number; up: number };

/** Average response time and share of successes per bucket, oldest first. */
export function uptimeHistory(
	id: string,
	range: UptimeRange,
	db: Db = getDb(),
	now = new Date()
): UptimePoint[] {
	const since = new Date(now.getTime() - RANGE_MS[range]).toISOString();
	const rows = db
		.select({ at: uptimeSample.at, ok: uptimeSample.ok, ms: uptimeSample.ms })
		.from(uptimeSample)
		.where(and(eq(uptimeSample.checkId, id), gte(uptimeSample.at, since)))
		.orderBy(uptimeSample.at)
		.all();
	const size = BUCKET_MS[range];
	const buckets = new Map<number, { n: number; ok: number; ms: number }>();
	for (const r of rows) {
		const key = Math.floor(Date.parse(r.at) / size) * size;
		const b = buckets.get(key) ?? { n: 0, ok: 0, ms: 0 };
		b.n++;
		if (r.ok) {
			b.ok++;
			b.ms += r.ms;
		}
		buckets.set(key, b);
	}
	return [...buckets.entries()].map(([key, b]) => ({
		at: new Date(key).toISOString(),
		ms: b.ok > 0 ? Math.round(b.ms / b.ok) : 0,
		up: Math.round((b.ok / b.n) * 100)
	}));
}
