// What is watched: the checks of sites and applications, made by themselves or by hand.
import { randomUUID } from 'node:crypto';
import { type AppRow, listApps } from '#lib/server/apps/apps.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { appKey, containerKey, portKey, wasHeldStill } from '#lib/server/platform/held-still.js';
import { uptimeCheck } from '#lib/server/db/schema.js';
import { resolve } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import { getSite, listSites, parseDomains, type SiteRow } from '#lib/server/sites/site-rows.js';
import { readSiteRules } from '#lib/server/sites/site-rules.js';
import { UPTIME_DOWN_AFTER, UPTIME_INTERVALS } from '#lib/uptime.js';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

export type UptimeCheckRow = typeof uptimeCheck.$inferSelect;

/** A target that is down and does not answer at all is asked at most this far apart. */
const UPTIME_BACKOFF_MAX_MIN = 15;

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

/**
 * What a check knows of the address it asked: with another address, or another idea of a good answer,
 * nothing of it holds. Kept, the status, the time and the failure of the old one were shown as the
 * new one's, and the failures went on counting.
 */
const FORGOTTEN = {
	state: 'unknown',
	failures: 0,
	since: null,
	lastAt: null,
	lastStatus: null,
	lastMs: null,
	lastError: null,
	measuredAt: null
} as const;

/**
 * The address a visitor opens: the first whole domain, https unless the site serves plain http. A
 * site of wildcards alone answers under any name in place of the star.
 */
export function siteUrl(row: Pick<SiteRow, 'domains' | 'tls'>): string {
	const domains = parseDomains(row);
	const host = domains.find((d) => !d.startsWith('*.')) ?? domains[0]?.replace('*', 'www');
	return `${row.tls === 'none' ? 'http' : 'https'}://${host ?? 'localhost'}/`;
}

/** Whether a name is one of the site's, a wildcard standing for one label. */
const isOwnName = (row: SiteRow, host: string): boolean => {
	const domains = parseDomains(row);
	return domains.includes(host) || domains.includes(host.replace(/^[^.]+/, '*'));
};

/** Whether visitors get the maintenance page now, which is no failure. */
const inMaintenance = (row: SiteRow): boolean => readSiteRules(row)?.maintenance.on ?? false;

/**
 * The program behind a site that asks for a password or lets only some addresses in: Caddy itself
 * answers this server's question then, and the site seemed up with nothing behind it.
 */
export function behindSite(
	check: Pick<UptimeCheckRow, 'targetKind' | 'targetId' | 'url'>,
	db: Db = getDb()
): string | null {
	const row = check.targetKind === 'site' && check.targetId ? getSite(check.targetId, db) : null;
	if (!row?.upstream || row.kind === 'static') return null;
	const { pathname, search } = new URL(check.url);
	const base = /^https?:\/\//.test(row.upstream) ? row.upstream : `http://${row.upstream}`;
	// set on the address, not joined to it: `//elsewhere` as a path would name another server
	const at = new URL(base);
	at.pathname = pathname;
	at.search = search;
	return at.href;
}

/**
 * Whether what the check asks was stopped for a backup at any time since `since`. A site leads to an
 * app, a container or a port of this server; an address may be the one of a site here.
 */
export function heldForBackup(
	check: Pick<UptimeCheckRow, 'targetKind' | 'targetId' | 'url'>,
	since: number,
	db: Db = getDb()
): boolean {
	if (check.targetKind === 'app') return wasHeldStill([appKey(check.targetId)], since);
	const host = new URL(check.url).hostname.toLowerCase();
	const row =
		check.targetKind === 'site'
			? getSite(check.targetId, db)
			: listSites(db).find((s) => isOwnName(s, host));
	if (!row) return false;
	const port = /^(?:https?:\/\/)?(?:127\.0\.0\.1|localhost):(\d+)/.exec(row.upstream ?? '')?.[1];
	return wasHeldStill(
		[
			...(row.appId ? [appKey(row.appId)] : []),
			...(row.container ? [containerKey(row.container)] : []),
			...(port ? [portKey(port)] : [])
		],
		since
	);
}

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
export function targetNow(
	row: Pick<UptimeCheckRow, 'targetKind' | 'targetId'>,
	db: Db,
	targets: Targets = loadTargets(db)
): { url: string; on: boolean; name: string } | null {
	if (row.targetKind === 'site') {
		const s = row.targetId ? targets.sites.get(row.targetId) : undefined;
		return s ? { url: siteUrl(s), on: s.enabled && !inMaintenance(s), name: s.name } : null;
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
export function syncChecks(db: Db = getDb(), now = new Date()): void {
	// every minute: without a check that follows a site or an app, nothing of them is read
	const following = listChecks(db).filter((row) => row.targetKind !== 'url');
	if (following.length === 0) return;
	const targets = loadTargets(db);
	for (const row of following) {
		const t = targetNow(row, db, targets);
		if (!t) {
			// here and below the state and its alert change together, or an alert of a check that is
			// gone or knows nothing any more stays open: no later look finds a change to close it
			db.transaction(() => {
				db.delete(uptimeCheck).where(eq(uptimeCheck.id, row.id)).run();
				if (row.state === 'down')
					resolve(
						'site.down',
						row.id,
						{ title: say('site_removed', { name: row.name || row.url }) },
						{ db }
					);
			});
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
		db.transaction(() => {
			db.update(uptimeCheck)
				.set({
					url,
					urlCustom,
					targetOn: t.on,
					...(url !== row.url
						? { ...FORGOTTEN, historyFrom: now.toISOString() }
						: reset
							? { state: 'unknown' as const, failures: 0, since: null, measuredAt: null }
							: {})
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
							: say(
									targets.sites.get(row.targetId ?? '')?.enabled
										? 'site_maintenance'
										: 'site_unpublished',
									{
										url: row.url
									}
								)
					},
					{ db }
				);
		});
	}
}

export const listChecks = (db: Db = getDb()): UptimeCheckRow[] =>
	db.select().from(uptimeCheck).all();

export const getCheck = (id: string, db: Db = getDb()): UptimeCheckRow | undefined =>
	db.select().from(uptimeCheck).where(eq(uptimeCheck.id, id)).get();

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
		return site && isOwnName(site, u.hostname.toLowerCase()) ? null : 'host';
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

/** Watches a site the usual way: its own address every five minutes, down after two in a row. */
export const watchSite = (site: string, db: Db = getDb()): string =>
	createCheck(
		newCheckInput.parse({
			kind: 'site',
			target: site,
			name: '',
			url: '',
			interval: 5,
			downAfter: 2,
			timeout: 10,
			expectStatus: '',
			keyword: ''
		}),
		db
	);

export const hostOf = (url: string): string => {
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
	db.transaction(() => {
		db.delete(uptimeCheck).where(eq(uptimeCheck.id, id)).run();
		if (row.state === 'down')
			resolve('site.down', id, { title: say('watch_removed', { url: row.url }) }, { db });
	});
	return true;
}

export function updateCheck(input: CheckInput, db: Db = getDb(), now = new Date()): void {
	const row = getCheck(input.id, db);
	if (!row) return;
	const auto = autoUrl(row, db);
	// an emptied address goes back to the target's own
	const url = input.url || auto || row.url;
	const moved = url !== row.url;
	// what was measured before is of another address, or judged by another idea of a good answer
	const another = moved || input.expectStatus !== row.expectStatus || input.keyword !== row.keyword;
	const other = another || input.timeout * 1000 !== row.timeoutMs;
	db.transaction(() => {
		db.update(uptimeCheck)
			.set({
				name: input.name || row.name,
				url,
				urlCustom: auto !== null && url !== auto,
				// what the old interval left unmeasured says nothing about the new one
				...(another ? { historyFrom: now.toISOString() } : {}),
				...(other ? FORGOTTEN : input.interval !== row.intervalMin ? { measuredAt: null } : {}),
				intervalMin: input.interval,
				downAfter: input.downAfter,
				timeoutMs: input.timeout * 1000,
				expectStatus: input.expectStatus,
				keyword: input.keyword
			})
			.where(eq(uptimeCheck.id, input.id))
			.run();
		// the alert was about the old check: with the state forgotten nothing would ever close it
		if (other && row.state === 'down')
			resolve(
				'site.down',
				row.id,
				{ title: say(moved ? 'watch_moved' : 'watch_changed', { url: row.url }) },
				{ db }
			);
	});
}

/** Turning a check off forgets its state, so a stale "down" does not stay open. */
export function setCheckEnabled(id: string, on: boolean, db: Db = getDb()): void {
	const row = getCheck(id, db);
	if (!row) return;
	db.transaction(() => {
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
	});
}
