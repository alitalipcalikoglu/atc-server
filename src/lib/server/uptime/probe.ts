// One look at an address: asked, judged, written down, and told when it goes down or comes back.
import { type Db, getDb } from '#lib/server/db/index.js';
import { uptimeCheck, uptimeGap, uptimeSample } from '#lib/server/db/schema.js';
import { fake } from '#lib/server/fake.js';
import { fire, isOpen, resolve } from '#lib/server/notify/events.js';
import { safeFetch } from '#lib/server/platform/safe-fetch.js';
import { type EventText, renderText, say, storeReason } from '#lib/server/notify/text.js';
import { publishScopes } from '#lib/server/platform/live.js';
import { NameError, resolverWorks } from '#lib/server/platform/names.js';
import {
	behindSite,
	effectiveInterval,
	getCheck,
	heldForBackup,
	hostOf,
	targetNow,
	type UptimeCheckRow
} from '#lib/server/uptime/checks.js';
import { errMessage } from '#lib/shared/error-message.js';
import type { UptimeState } from '#lib/uptime.js';
import { eq } from 'drizzle-orm';

export type ProbeResult = {
	ok: boolean;
	status: number | null;
	ms: number;
	error: EventText | null;
	/** The run says nothing about the target: no name server answers, or a backup had stopped it. */
	unmeasured?: 'dns' | 'backup';
};
export type Prober = (check: UptimeCheckRow) => Promise<ProbeResult>;

/** A keyword is searched in the first part of the page only. */
const KEYWORD_BYTES = 512 * 1024;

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
		const ask = (url: string, host?: string) =>
			safeFetch(
				url,
				{
					method: 'GET',
					timeoutMs: check.timeoutMs,
					maxBytes: check.keyword ? KEYWORD_BYTES : 1024,
					headers: { accept: 'text/html,*/*', ...(host ? { host } : {}) },
					lane: 'checks',
					// a site that redirects (http → https, / → /login) is up: judge the 3xx, do not follow it
					redirects: 'return'
				},
				// a site or an app of this server may resolve to its LAN address; any other address must
				// be public (no checks against internal services)
				{ allowHttp: true, allowPrivate: check.targetKind !== 'url' }
			);
		let res = await ask(check.url);
		// the answer of the site's password or address list says nothing about what is behind them
		if ((res.status === 401 || res.status === 403) && res.status !== check.expectStatus) {
			const behind = behindSite(check);
			if (behind) res = await ask(behind, new URL(check.url).host);
		}
		const problem = judge(check, res.status, res.text, res.headers.get('location'));
		return { ok: problem === null, status: res.status, ms: ms(), error: problem };
	} catch (e) {
		const took = ms();
		// No name server answered. When none answers for names that surely exist either, this server's
		// DNS is down and nothing is known about the target; otherwise the fault is the name's own.
		if (e instanceof NameError && e.unanswered && !(await resolverWorks()))
			return { ok: false, status: null, ms: took, error: say('dns_silent'), unmeasured: 'dns' };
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
	let result = await prober(start);
	// stopped on purpose, by this panel: away, but not failing
	if (!result.ok && !result.unmeasured && heldForBackup(start, Date.parse(at), db))
		result = { ...result, error: say('held_for_backup'), unmeasured: 'backup' };
	// the state is taken after the probe: a sync or a settings change during it is not overwritten
	const row = getCheck(start.id, db);
	if (!row) return result;
	if (!row.enabled || !row.targetOn || probeSettings(row) !== probeSettings(start)) return result;
	const waited = delayMs === null ? {} : { delayMs };
	if (result.unmeasured) {
		// neither up nor down: the state stays as it was, the time is counted as not measured
		if (result.unmeasured === 'dns') dnsSilentSince ??= Date.parse(at);
		db.update(uptimeCheck)
			.set({ lastAt: at, lastError: result.error && storeReason(result.error), ...waited })
			.where(eq(uptimeCheck.id, row.id))
			.run();
		return result;
	}
	const next = nextState(row, result.ok);
	const changed = next.state !== row.state;
	// All or nothing: a state that was stored and an alert that was not would never be told, since
	// the next look finds no change.
	db.transaction(() => store(row, result, next, at, waited, db));
	// the uptime list and the home tiles show the state: open pages follow a change at once
	if (changed) publishScopes(['uptime', 'home', 'sites', 'apps']);
	return result;
}

function store(
	row: UptimeCheckRow,
	result: ProbeResult,
	next: ReturnType<typeof nextState>,
	at: string,
	waited: { delayMs?: number },
	db: Db
): void {
	const changed = next.state !== row.state;
	noteGap(row, at, db);
	db.insert(uptimeSample)
		.values({
			checkId: row.id,
			at,
			ok: result.ok,
			ms: result.ms,
			status: result.status,
			secs: secondsOf(row, at)
		})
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
}

/** Runs may come this late before the time counts as not measured (a busy minute, a slow target). */
export const gapAfter = (intervalMin: number): number => (intervalMin * 1.5 + 1) * 60_000;

/** The time a look stands for: since the one before it, at most the interval of the check. */
function secondsOf(row: UptimeCheckRow, at: string): number {
	const own = row.intervalMin * 60;
	if (!row.measuredAt) return own;
	return Math.max(
		1,
		Math.min(own, Math.round((Date.parse(at) - Date.parse(row.measuredAt)) / 1000))
	);
}

/**
 * Writes down the time before this run no look stands for. A target that is down and silent is asked
 * less often on purpose (`effectiveInterval`): what lies between two such looks is taken for down, and
 * kept apart, at its own time. Longer than that, nothing is known: the panel or its DNS was away.
 */
function noteGap(row: UptimeCheckRow, at: string, db: Db): void {
	if (!row.measuredAt) return;
	const last = Date.parse(row.measuredAt);
	const now = Date.parse(at);
	const every = effectiveInterval(row);
	const due = last + every * 60_000;
	const note = (from: number, to: number, down: boolean) =>
		db
			.insert(uptimeGap)
			.values({
				checkId: row.id,
				fromAt: new Date(from).toISOString(),
				toAt: new Date(to).toISOString(),
				down
			})
			.onConflictDoNothing()
			.run();
	// each look stands for the time before it (`secondsOf`): a stretch ends where that begins, or the
	// last minutes of it counted as measured and as not measured
	const own = row.intervalMin * 60_000;
	const quiet = Math.min(now, due) - own;
	if (every > row.intervalMin && quiet > last) note(last, quiet, true);
	if (now - last > gapAfter(every)) note(Math.max(last, quiet), now - own, false);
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
