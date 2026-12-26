// Uptime monitoring: every site (through its own domain, as a visitor reaches it) and every app
// (on its local port, past the proxy) is requested on a schedule. Two failures in a row mark the
// target down and fire a notification; the first success marks it up again and resolves it. Each
// check is kept as a sample for the response time chart and the uptime percentages (30 days).
import { errMessage } from '#lib/shared/error-message.js';
import { fake } from '#lib/server/fake.js';
import { getMaintenance } from '#lib/server/panel/maintenance-settings.js';
import { renderText, say, storeReason, type EventText } from '#lib/server/notify/text.js';
import { log } from '#lib/server/log.js';
import { newestBehindClock } from '#lib/server/db/ahead-of-clock.js';
import { deleteInChunks } from '#lib/server/db/chunked.js';
import { publishScopes } from '#lib/server/platform/live.js';
import { randomUUID } from 'node:crypto';
import { and, desc, eq, gt, gte, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { listApps, type AppRow } from '#lib/server/apps/apps.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { uptimeCheck, uptimeGap, uptimeHour, uptimeSample } from '#lib/server/db/schema.js';
import { fire, isOpen, resolve } from '#lib/server/notify/events.js';
import { safeFetch } from '#lib/server/notify/safe-fetch.js';
import { NameError, resolverWorks } from '#lib/server/platform/names.js';
import { listSites, parseDomains, type SiteRow } from '#lib/server/sites/sites.js';
import {
	UPTIME_DOWN_AFTER,
	UPTIME_INTERVALS,
	UPTIME_RANGES,
	type UptimeHistoryRange,
	type UptimeRange,
	type UptimeState
} from '#lib/uptime.js';

export type UptimeCheckRow = typeof uptimeCheck.$inferSelect;
export type ProbeResult = {
	ok: boolean;
	status: number | null;
	ms: number;
	error: EventText | null;
	/** The run says nothing about the target (no name server answers this server). */
	unmeasured?: true;
};
export type Prober = (check: UptimeCheckRow) => Promise<ProbeResult>;

/** Checks run side by side: this many normally... */
export const UPTIME_PARALLEL = 6;
/**
 * ...and up to this many while a long queue waits (many targets, or targets that do not answer and
 * hold a worker for their whole timeout). A probe in flight is one socket and a few kilobytes.
 */
export const UPTIME_MAX_PARALLEL = 100;
/** One more worker for every this many checks waiting or running, between the two limits. */
const CHECKS_PER_WORKER = 5;

/** How many checks may run at once with `backlog` checks queued or running. */
export const uptimePoolSize = (backlog: number): number =>
	Math.min(UPTIME_MAX_PARALLEL, Math.max(UPTIME_PARALLEL, Math.ceil(backlog / CHECKS_PER_WORKER)));
/** A keyword is searched in the first part of the page only. */
const KEYWORD_BYTES = 512 * 1024;

export const checkId = (kind: 'site' | 'app', id: string) => `${kind}:${id}`;

// ---- targets -------------------------------------------------------------------------------------

/** The address a visitor opens: the first domain, https unless the site serves plain http. */
export const siteUrl = (row: Pick<SiteRow, 'domains' | 'tls'>): string =>
	`${row.tls === 'none' ? 'http' : 'https'}://${parseDomains(row)[0] ?? 'localhost'}/`;

/** The app's own port on this server; the health path when it has one. */
export const appUrl = (row: Pick<AppRow, 'port' | 'healthPath'>): string =>
	`http://127.0.0.1:${row.port}${row.healthPath ?? '/'}`;

/** The sites and apps by id, read once for a whole pass over the checks. */
type Targets = { sites: Map<string, SiteRow>; apps: Map<string, AppRow> };
const loadTargets = (db: Db): Targets => ({
	sites: new Map(listSites(db).map((s) => [s.id, s])),
	apps: new Map(listApps(db).map((a) => [a.id, a]))
});

/** Where a site or an app is reached now, and whether it is on; null when it is gone. */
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
	// every minute: without a check that follows a site or an app, nothing of them is read
	const following = listChecks(db).filter((row) => row.targetKind !== 'url');
	if (following.length === 0) return;
	const targets = loadTargets(db);
	for (const row of following) {
		const t = targetNow(row, db, targets);
		if (!t) {
			db.delete(uptimeCheck).where(eq(uptimeCheck.id, row.id)).run();
			if (row.state === 'down')
				resolve(
					'site.down',
					row.id,
					{ title: say('site_removed', { name: row.name || row.url }) },
					{ db }
				);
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
				...(reset ? { state: 'unknown' as const, failures: 0, since: null, measuredAt: null } : {})
			})
			.where(eq(uptimeCheck.id, id))
			.run();
		if (reset && row.state === 'down')
			resolve(
				'site.down',
				id,
				{
					title: t.on
						? say('site_moved', { to: t.url, from: row.url })
						: say('site_unpublished', { url: row.url })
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

/**
 * Why an edited check's address is refused, or null. Empty means the site's or app's own address,
 * as when the check was added; only a check of a bare address needs one.
 */
export function editUrlProblem(
	check: Pick<UptimeCheckRow, 'targetKind' | 'targetId'>,
	url: string,
	db: Db = getDb()
): 'invalid' | 'host' | null {
	if (url) return urlProblem(check, url, db);
	return check.targetKind === 'url' ? 'invalid' : null;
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
		resolve('site.down', id, { title: say('watch_removed', { url: row.url }) }, { db });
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
			// what the old address or interval left unmeasured says nothing about the new one
			...(url !== row.url || input.interval !== row.intervalMin ? { measuredAt: null } : {}),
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
		.set(
			on
				? { enabled: true, measuredAt: null }
				: { enabled: false, state: 'unknown', failures: 0, since: null, measuredAt: null }
		)
		.where(eq(uptimeCheck.id, id))
		.run();
	if (!on && row.state === 'down')
		resolve('site.down', id, { title: say('watch_off', { url: row.url }) }, { db });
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
): EventText | null {
	const statusOk = check.expectStatus === null ? status < 500 : status === check.expectStatus;
	if (!statusOk) return `HTTP ${status}`;
	// the keyword is on the page the redirect leads to, which is not fetched: say so instead of
	// "keyword not found"
	if (check.keyword && status >= 300 && status < 400)
		return say('keyword_redirect', { status, location: location ?? '?' });
	if (check.keyword && !body.includes(check.keyword)) return say('keyword_missing');
	return null;
}

const errText = (e: unknown) => errMessage(e).slice(0, 300);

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
				lane: 'checks',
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
		const took = ms();
		// No name server answered. When none answers for names that surely exist either, this server's
		// DNS is down and nothing is known about the target; otherwise the fault is the name's own.
		if (e instanceof NameError && e.unanswered && !(await resolverWorks()))
			return { ok: false, status: null, ms: took, error: say('dns_silent'), unmeasured: true };
		return { ok: false, status: null, ms: took, error: errText(e) };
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
	now: () => Date = () => new Date(),
	/** How long it waited for its turn; null for a run the user asked for. */
	delayMs: number | null = null
): Promise<ProbeResult> {
	// a probe with the same settings already going is shared; after a change a new one starts
	const key = `${row.id}\n${probeSettings(row)}`;
	const running = inFlight.get(key);
	if (running) return running;
	const run = probeAndStore(row, prober, db, now, delayMs).finally(() => inFlight.delete(key));
	inFlight.set(key, run);
	return run;
}

async function probeAndStore(
	start: UptimeCheckRow,
	prober: Prober,
	db: Db,
	now: () => Date,
	delayMs: number | null
): Promise<ProbeResult> {
	// the check counts from when it started: a slow answer does not push the next one back
	const at = now().toISOString();
	const result = await prober(start);
	// the state is taken after the probe: a sync or a settings change during it is not overwritten
	const row = getCheck(start.id, db);
	if (!row) return result;
	if (!row.enabled || !row.targetOn || probeSettings(row) !== probeSettings(start)) return result;
	const waited = delayMs === null ? {} : { delayMs };
	if (result.unmeasured) {
		// neither up nor down: the state stays as it was, the time is counted as not measured
		dnsSilentSince ??= Date.parse(at);
		db.update(uptimeCheck)
			.set({ lastAt: at, lastError: result.error && storeReason(result.error), ...waited })
			.where(eq(uptimeCheck.id, row.id))
			.run();
		return result;
	}
	noteGap(row, at, db);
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
			measuredAt: at,
			...waited,
			lastStatus: result.status,
			lastMs: result.ms,
			lastError: result.error && storeReason(result.error)
		})
		.where(eq(uptimeCheck.id, row.id))
		.run();
	const name = targetName(row, db);
	// the uptime list and the home tiles show the state: open pages follow a change at once
	if (changed) publishScopes(['uptime', 'home', 'sites', 'apps']);
	if (changed && next.state === 'down')
		fire(
			'site.down',
			row.id,
			{
				severity: 'critical',
				title: say('site_down', { name }),
				body: result.error
					? say('reason_of', { subject: row.url, reason: result.error })
					: say('site_down_body', { url: row.url }),
				data: {
					url: row.url,
					status: result.status,
					error: result.error && renderText(result.error, 'en')
				}
			},
			{ db }
		);
	else if (changed && next.state === 'up' && row.state === 'down')
		resolve('site.down', row.id, { title: say('site_up', { name }) }, { db });
	return result;
}

// ---- time that was not measured ------------------------------------------------------------------

/** Runs may come this late before the time counts as not measured (a busy minute, a slow target). */
const gapAfter = (intervalMin: number): number => (intervalMin * 1.5 + 1) * 60_000;

/** Writes down the stretch before this run in which the check was on but did not measure. */
function noteGap(
	row: Pick<UptimeCheckRow, 'id' | 'measuredAt' | 'intervalMin'>,
	at: string,
	db: Db
): void {
	if (!row.measuredAt) return;
	const last = Date.parse(row.measuredAt);
	if (Date.parse(at) - last <= gapAfter(row.intervalMin)) return;
	db.insert(uptimeGap)
		.values({
			checkId: row.id,
			fromAt: new Date(last + row.intervalMin * 60_000).toISOString(),
			toAt: at
		})
		.onConflictDoNothing()
		.run();
}

/** Milliseconds of the range in which each check was on but not measured, the open stretch too. */
export function unmeasuredMs(
	range: UptimeHistoryRange,
	db: Db = getDb(),
	now = new Date()
): Map<string, number> {
	const from = now.getTime() - RANGE_MS[range];
	const out = new Map<string, number>();
	const add = (id: string, a: number, b: number) => {
		const ms = Math.min(b, now.getTime()) - Math.max(a, from);
		if (ms > 0) out.set(id, (out.get(id) ?? 0) + ms);
	};
	for (const g of db
		.select()
		.from(uptimeGap)
		.where(gt(uptimeGap.toAt, new Date(from).toISOString()))
		.all())
		add(g.checkId, Date.parse(g.fromAt), Date.parse(g.toAt));
	for (const c of listChecks(db)) {
		if (!c.measuredAt || !c.enabled || !c.targetOn) continue;
		const last = Date.parse(c.measuredAt);
		if (now.getTime() - last > gapAfter(c.intervalMin))
			add(c.id, last + c.intervalMin * 60_000, now.getTime());
	}
	return out;
}

/** When checks began to find no name server that answers; null while names resolve. */
let dnsSilentSince: number | null = null;
/** One minute without DNS is a hiccup; after this it is told, once, instead of one alert per site. */
const DNS_ALERT_AFTER_MS = 90_000;

/** The minute task's look at this server's DNS, only while a check found it silent. */
export async function watchDns(
	db: Db = getDb(),
	now = new Date(),
	works: () => Promise<boolean> = resolverWorks
): Promise<void> {
	if (dnsSilentSince === null && !isOpen('dns.down', 'server', db)) return;
	if (await works()) {
		dnsSilentSince = null;
		resolve('dns.down', 'server', { title: say('dns_back') }, { db });
		return;
	}
	dnsSilentSince ??= now.getTime();
	if (now.getTime() - dnsSilentSince >= DNS_ALERT_AFTER_MS)
		fire(
			'dns.down',
			'server',
			{ severity: 'critical', title: say('dns_down'), body: say('dns_down_body') },
			{ db }
		);
}

// ---- how the queue keeps up ----------------------------------------------------------------------

/** What each of the last 60 minutes saw: the longest wait, and runs that waited a whole interval. */
type QueueMinute = { at: number; maxMs: number; late: number };
const queueMinutes: QueueMinute[] = [];
function noteWait(ms: number, intervalMin: number, at: number): void {
	const minute = Math.floor(at / 60_000);
	let m = queueMinutes.at(-1);
	if (!m || m.at !== minute) {
		queueMinutes.push((m = { at: minute, maxMs: 0, late: 0 }));
		while (queueMinutes[0].at < minute - 60) queueMinutes.shift();
	}
	m.maxMs = Math.max(m.maxMs, ms);
	if (ms > intervalMin * 60_000) m.late++;
}

export type UptimeQueue = { waiting: number; running: number; maxDelayMs: number };
/** Checks waiting and running now, and the longest any waited for its turn in the last hour. */
export function uptimeQueue(now = Date.now()): UptimeQueue {
	const since = Math.floor(now / 60_000) - 60;
	const oldest = waiting[0] ? now - waiting[0].queuedAt : 0;
	return {
		waiting: waiting.length,
		running: workers,
		maxDelayMs: Math.max(oldest, ...queueMinutes.filter((m) => m.at >= since).map((m) => m.maxMs))
	};
}

/** Tells when checks wait longer than their own interval: the monitoring no longer keeps up. */
export function watchQueue(db: Db = getDb(), now = Date.now()): void {
	const recent = queueMinutes.filter((m) => m.at >= Math.floor(now / 60_000) - 10);
	const late = recent.reduce((n, m) => n + m.late, 0);
	if (late > 0)
		fire(
			'uptime.late',
			'queue',
			{
				severity: 'warning',
				title: say('uptime_late', { count: late }),
				body: say('uptime_late_body', {
					minutes: Math.ceil(Math.max(...recent.map((m) => m.maxMs)) / 60_000)
				}),
				data: { late }
			},
			{ db }
		);
	else if (isOpen('uptime.late', 'queue', db))
		resolve('uptime.late', 'queue', { title: say('uptime_late_over') }, { db });
}

/** A target that is down and does not answer at all is asked at most this far apart. */
export const UPTIME_BACKOFF_MAX_MIN = 15;

/**
 * Minutes until the check runs again. A target that is down and lets every request run into its
 * timeout holds a worker for the whole timeout: hundreds of those would fill the pool every minute
 * and make the live ones late. Such a check waits twice as long after each failure, up to 15 minutes
 * (never less than its own interval); one that answers, even with an error, keeps its interval.
 */
export function effectiveInterval(
	row: Pick<
		UptimeCheckRow,
		'intervalMin' | 'state' | 'failures' | 'downAfter' | 'lastStatus' | 'lastMs' | 'timeoutMs'
	>
): number {
	const silent = row.lastStatus === null && (row.lastMs ?? 0) >= row.timeoutMs - 1_000;
	if (row.state !== 'down' || !silent) return row.intervalMin;
	const over = Math.max(0, row.failures - row.downAfter);
	return Math.max(
		row.intervalMin,
		Math.min(row.intervalMin * 2 ** Math.min(over, 10), UPTIME_BACKOFF_MAX_MIN)
	);
}

/** Whether a check is due at `now`: never ran, or its interval passed (a few seconds of slack). */
export const isDue = (
	row: Pick<UptimeCheckRow, 'enabled' | 'targetOn' | 'lastAt'> &
		Parameters<typeof effectiveInterval>[0],
	now: Date
): boolean =>
	row.enabled &&
	row.targetOn &&
	(row.lastAt === null ||
		now.getTime() - Date.parse(row.lastAt) >= effectiveInterval(row) * 60_000 - 5_000 ||
		// last run "in the future": the clock was ahead then. Waiting for that date would stop the
		// check for as long as the clock was wrong by
		Date.parse(row.lastAt) - now.getTime() > effectiveInterval(row) * 60_000);

/**
 * Checks waiting for a worker or running: a pool of workers (uptimePoolSize) takes them in order. The pool outlives
 * the minute task, so a slow target never makes the scheduler skip a minute for the others; a
 * check still queued or running is not queued again.
 */
type Queued = { id: string; prober: Prober; db: Db; now: Date; queuedAt: number };
const waiting: Queued[] = [];
const pending = new Set<string>();
let workers = 0;
let idle: Promise<void> = Promise.resolve();
let wake: (() => void) | null = null;

function pump(): void {
	while (workers < uptimePoolSize(workers + waiting.length) && waiting.length > 0) {
		const q = waiting.shift()!;
		workers++;
		// in a turn of its own: what throws while the row is read (a database that is busy or gone)
		// gives the place back like a check that failed. Thrown here it kept the place for good, and
		// after as many of those as the pool has places no check ran any more (audit 2026-12-23)
		void Promise.resolve()
			.then(() => {
				// read again: the row may have changed while it waited
				const row = getCheck(q.id, q.db);
				const waitedMs = Date.now() - q.queuedAt;
				if (row) noteWait(waitedMs, row.intervalMin, Date.now());
				return row && isDue(row, q.now)
					? runCheck(row, q.prober, q.db, undefined, waitedMs)
					: undefined;
			})
			.catch((err: unknown) => log.warn({ err, check: q.id }, 'uptime check not run'))
			.finally(() => {
				workers--;
				pending.delete(q.id);
				pump();
				if (workers === 0 && waiting.length === 0) {
					wake?.();
					wake = null;
				}
			});
	}
}

/** Resolves once every queued check has run (tests, shutdown). */
export const uptimeSettled = (): Promise<void> => idle;

/**
 * The minute task: queues every due check for the worker pool and returns at once; sums finished
 * hours and removes old samples once an hour. Returns how many checks it queued.
 */
export function runDueChecks(
	prober: Prober = defaultProber,
	db: Db = getDb(),
	now = new Date()
): Promise<number> {
	syncChecks(db);
	const due = listChecks(db).filter((r) => isDue(r, now) && !pending.has(r.id));
	if (due.length > 0 && workers === 0 && waiting.length === 0)
		idle = new Promise((r) => (wake = r));
	for (const r of due) {
		pending.add(r.id);
		waiting.push({ id: r.id, prober, db, now, queuedAt: Date.now() });
	}
	pump();
	watchQueue(db);
	void watchDns(db, now).catch((err: unknown) => log.warn({ err }, 'dns not checked'));
	rollupHours(db, now);
	if (now.getMinutes() === 7)
		void pruneSamples(db, now).catch((err: unknown) => log.warn({ err }, 'uptime prune failed'));
	return Promise.resolve(due.length);
}

const HOUR = 3_600_000;
/** Longer than the longest check (30 s timeout) plus its wait in the queue. */
export const ROLLUP_GRACE_MS = 120_000;
const hourStart = (t: number): string => new Date(Math.floor(t / HOUR) * HOUR).toISOString();
/** The hour key of a sample's ISO time, in SQL (the times are UTC ISO strings). */
const hourOf = sql`substr(${uptimeSample.at}, 1, 13) || ':00:00.000Z'`;

/**
 * Sums every finished hour that has no row yet. Runs with the minute task; only the first run of an
 * hour finds work, and it reads that hour's samples only.
 */
export function rollupHours(db: Db = getDb(), now = new Date()): void {
	// an hour is summed once the checks that started in it have all finished (a check is stored
	// under its start time when it ends, up to a timeout later)
	const current = hourStart(now.getTime() - ROLLUP_GRACE_MS);
	const last = newestBehindClock(
		db,
		'uptime hours',
		() =>
			db.select({ at: uptimeHour.at }).from(uptimeHour).orderBy(desc(uptimeHour.at)).limit(1).get()
				?.at,
		[
			{ table: uptimeHour, at: uptimeHour.at },
			{ table: uptimeSample, at: uptimeSample.at }
		],
		now.getTime(),
		HOUR
	);
	// the first run starts at the oldest sample
	const oldest = last
		? null
		: db.select({ at: uptimeSample.at }).from(uptimeSample).orderBy(uptimeSample.at).limit(1).get()
				?.at;
	const from = last
		? new Date(Date.parse(last) + HOUR).toISOString()
		: oldest
			? hourStart(Date.parse(oldest))
			: current;
	if (from >= current) return;
	db.run(sql`insert or ignore into ${uptimeHour} (check_id, at, n, ok, ms_sum)
		select ${uptimeSample.checkId}, ${hourOf}, count(*), sum(${uptimeSample.ok}),
			sum(case when ${uptimeSample.ok} then ${uptimeSample.ms} else 0 end)
		from ${uptimeSample}
		where ${uptimeSample.at} >= ${from} and ${uptimeSample.at} < ${current}
		group by ${uptimeSample.checkId}, ${hourOf}`);
}

/**
 * Where the hour sums end: hours before it are read from their sums, everything from it on from
 * the samples, so a sample is counted exactly once (also the ones stored late, see rollupHours).
 */
export function summedUntil(db: Db = getDb()): string {
	const last = db
		.select({ at: uptimeHour.at })
		.from(uptimeHour)
		.orderBy(desc(uptimeHour.at))
		.limit(1)
		.get()?.at;
	return last ? new Date(Date.parse(last) + HOUR).toISOString() : new Date(0).toISOString();
}

/** Samples are kept two days (the day chart and the hour in progress); hours as long as the history. */
export const KEEP_RAW_DAYS = 2;

export async function pruneSamples(db: Db = getDb(), now = new Date()): Promise<void> {
	const raw = new Date(now.getTime() - KEEP_RAW_DAYS * 86_400_000).toISOString();
	// a sample goes only once its hour was summed
	const summed = summedUntil(db);
	const cutoff = summed < raw ? summed : raw;
	await deleteInChunks(db, uptimeSample, lt(uptimeSample.at, cutoff));
	const days = getMaintenance(db).uptimeDays;
	await pruneHours(days, db, now);
	await deleteInChunks(db, uptimeGap, lt(uptimeGap.toAt, hoursCutoff(days, now)));
}

/** Hour sums go a day after the kept days, so the longest range always has its first hours. */
export const hoursCutoff = (days: number, now: Date): string =>
	new Date(now.getTime() - (days + 1) * 86_400_000).toISOString();
export const pruneHours = (days: number, db: Db = getDb(), now = new Date()): Promise<number> =>
	deleteInChunks(db, uptimeHour, lt(uptimeHour.at, hoursCutoff(days, now)));

// ---- reading -------------------------------------------------------------------------------------

const RANGE_MS: Record<UptimeHistoryRange, number> = {
	'24h': 86_400_000,
	'7d': 7 * 86_400_000,
	'30d': 30 * 86_400_000,
	'90d': 90 * 86_400_000,
	'365d': 365 * 86_400_000
};
/** Chart buckets: 5 minutes for a day, an hour for a week, 6 hours for a month, a day beyond. */
const BUCKET_MS: Record<UptimeHistoryRange, number> = {
	'24h': 300_000,
	'7d': 3_600_000,
	'30d': 21_600_000,
	'90d': 86_400_000,
	'365d': 86_400_000
};

/**
 * Share of successful checks in each range, null when there was no check in it. Exact: hours before
 * `summedUntil` from their sums, the rest from the samples. The day starts exactly 24 hours ago (its
 * samples are kept); the week and the month start at the top of the hour that began 7 or 30 days
 * ago (the samples of that time are gone, and a share of an hour's sum would be a guess). The cost
 * follows the number of checks and hours, never how often the checks ran.
 */
export function uptimePercents(
	db: Db = getDb(),
	now = new Date()
): Map<string, Record<UptimeRange, number | null>> {
	return percentsOf(db, now);
}
/** The page's own percents hold this long: checks run once a minute, and each adds one sample. */
export const PERCENTS_KEEP_MS = 20_000;
let percentsKept: { at: number; value: ReturnType<typeof percentsOf> } | null = null;
/**
 * The percents of the panel's database for the Uptime page. The sums run on the main thread and
 * take a third of a second with 500 checks; every load and refresh of the page ran them again
 * (audit 2026-12-23). A check run by hand forgets them (`forgetPercents`).
 */
export function uptimePercentsKept(
	now = Date.now(),
	read: () => ReturnType<typeof percentsOf> = () => percentsOf(getDb(), new Date(now))
): ReturnType<typeof percentsOf> {
	if (!percentsKept || now - percentsKept.at >= PERCENTS_KEEP_MS || now < percentsKept.at)
		percentsKept = { at: now, value: read() };
	return percentsKept.value;
}
export const forgetPercents = (): void => void (percentsKept = null);
function percentsOf(db: Db, now: Date): Map<string, Record<UptimeRange, number | null>> {
	const out = new Map<string, Record<UptimeRange, number | null>>();
	const boundary = summedUntil(db);
	const bound = Date.parse(boundary);
	const rawFrom = now.getTime() - KEEP_RAW_DAYS * 86_400_000;
	const samples = (from: number, to: number | null) =>
		db
			.select({
				checkId: uptimeSample.checkId,
				n: sql<number>`count(*)`,
				ok: sql<number>`sum(${uptimeSample.ok})`
			})
			.from(uptimeSample)
			.where(
				to === null
					? gte(uptimeSample.at, new Date(from).toISOString())
					: and(
							gte(uptimeSample.at, new Date(from).toISOString()),
							lt(uptimeSample.at, new Date(to).toISOString())
						)
			)
			.groupBy(uptimeSample.checkId)
			.all();
	for (const range of UPTIME_RANGES) {
		let start = now.getTime() - RANGE_MS[range];
		if (start < rawFrom) start = Math.floor(start / HOUR) * HOUR;
		const sums = new Map<string, { n: number; ok: number }>();
		const add = (id: string, n: number, ok: number): void => {
			const v = sums.get(id) ?? { n: 0, ok: 0 };
			sums.set(id, { n: v.n + n, ok: v.ok + ok });
		};
		if (start < bound) {
			const firstHour = Math.ceil(start / HOUR) * HOUR;
			// the part of an hour before the first whole one (the day only: its samples are kept)
			if (firstHour > start) for (const r of samples(start, firstHour)) add(r.checkId, r.n, r.ok);
			for (const r of db
				.select({
					checkId: uptimeHour.checkId,
					n: sql<number>`sum(${uptimeHour.n})`,
					ok: sql<number>`sum(${uptimeHour.ok})`
				})
				.from(uptimeHour)
				.where(
					and(gte(uptimeHour.at, new Date(firstHour).toISOString()), lt(uptimeHour.at, boundary))
				)
				.groupBy(uptimeHour.checkId)
				.all())
				add(r.checkId, r.n, r.ok);
		}
		for (const r of samples(Math.max(start, bound), null)) add(r.checkId, r.n, r.ok);
		for (const [id, v] of sums) {
			const entry = out.get(id) ?? { '24h': null, '7d': null, '30d': null };
			entry[range] = v.n > 0 ? Math.round((v.ok / v.n) * 10_000) / 100 : null;
			out.set(id, entry);
		}
	}
	return out;
}

export type UptimePoint = { at: string; ms: number; up: number };

/** Average response time and share of successes per bucket, oldest first. */
export const uptimeHistory = (
	id: string,
	range: UptimeHistoryRange,
	db: Db = getDb(),
	now = new Date()
): UptimePoint[] => uptimeRange(id, range, db, now).points;

/** The points of a range and the share of its checks that succeeded; null when there was none. */
export function uptimeRange(
	id: string,
	range: UptimeHistoryRange,
	db: Db = getDb(),
	now = new Date()
): { points: UptimePoint[]; percent: number | null; unmeasuredMs: number } {
	const size = BUCKET_MS[range];
	const buckets = new Map<number, { n: number; ok: number; ms: number }>();
	const add = (at: string, n: number, ok: number, ms: number) => {
		const key = Math.floor(Date.parse(at) / size) * size;
		const b = buckets.get(key) ?? { n: 0, ok: 0, ms: 0 };
		b.n += n;
		b.ok += ok;
		b.ms += ms;
		buckets.set(key, b);
	};
	const current = summedUntil(db);
	// the day chart (5-minute points) reads the samples; the week and month the hour sums, then
	// the samples not summed yet
	const daySince = new Date(now.getTime() - RANGE_MS[range]).toISOString();
	const rawSince = range === '24h' || current < daySince ? daySince : current;
	if (range !== '24h')
		for (const h of db
			.select()
			.from(uptimeHour)
			.where(
				and(
					eq(uptimeHour.checkId, id),
					gte(uptimeHour.at, hourStart(now.getTime() - RANGE_MS[range])),
					lt(uptimeHour.at, current)
				)
			)
			.orderBy(uptimeHour.at)
			.all())
			add(h.at, h.n, h.ok, h.msSum);
	for (const r of db
		.select({ at: uptimeSample.at, ok: uptimeSample.ok, ms: uptimeSample.ms })
		.from(uptimeSample)
		.where(and(eq(uptimeSample.checkId, id), gte(uptimeSample.at, rawSince)))
		.orderBy(uptimeSample.at)
		.all())
		add(r.at, 1, r.ok ? 1 : 0, r.ok ? r.ms : 0);
	const points = [...buckets.entries()]
		.sort((a, b) => a[0] - b[0])
		.map(([key, b]) => ({
			at: new Date(key).toISOString(),
			ms: b.ok > 0 ? Math.round(b.ms / b.ok) : 0,
			up: Math.round((b.ok / b.n) * 100)
		}));
	let n = 0;
	let ok = 0;
	for (const b of buckets.values()) {
		n += b.n;
		ok += b.ok;
	}
	return {
		points,
		percent: n > 0 ? Math.round((ok / n) * 10_000) / 100 : null,
		unmeasuredMs: unmeasuredMs(range, db, now).get(id) ?? 0
	};
}
