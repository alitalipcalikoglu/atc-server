// What ATC Server itself costs the machine, for the Server page: the panel's and the agent's memory,
// CPU, open files and event loop delay, how long pages, API calls and agent calls took over the last
// minute, the cache hit rate, the panel database on disk and its last care, the heavy jobs at work
// or waiting, and the last day of CPU and memory (one row a minute, kept 7 days).
import { withLightRecords } from '#lib/server/platform/scheduler.js';
import { getNightly } from '#lib/server/platform/maintenance-settings.js';
import { stat } from 'node:fs/promises';
import { gte, lt, sql } from 'drizzle-orm';
import { agent } from '#lib/server/agent/client.js';
import { config } from '#lib/server/config.js';
import { deleteInChunks } from '#lib/server/db/chunked.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { selfSample } from '#lib/server/db/schema.js';
import { heavyJobs } from '#lib/server/platform/heavy-jobs.js';
import { log } from '#lib/server/log.js';
import { fire, notify, resolve, resolveMissing } from '#lib/server/notify/events.js';
import { say, type Said } from '#lib/server/notify/text.js';
import { tellMemoryEnds } from '#lib/server/notify/memory-ends.js';
import { reapplyVpn, tellUndone } from '#lib/server/security/security-undone.js';
import { tellLastUpdate } from '#lib/server/notify/panel-update.js';
import { resumeUpgrade } from '#lib/server/host/system.js';
import {
	agentCallTimes,
	apiTimes,
	cacheHitRate,
	pageTimes
} from '#lib/server/platform/self-stats.js';
import type { OpResult } from '#lib/shared/agent/ops.js';
import { getSetting, type SettingValue } from '#lib/server/settings.js';
import { scheduleStates } from '#lib/server/platform/schedule-ledger.js';
import { lastEnds, lookForRestarts, type Watched } from '#lib/server/host/unit-restarts.js';
import { uptimeQueue, type UptimeQueue } from '#lib/server/uptime/queue.js';
import { selfUsage } from '#lib/shared/node/self-usage.js';
import type { MinuteFigures } from '#lib/shared/node/minute-window.js';
import type { SelfUsage } from '#lib/shared/agent/ops.js';

export type SelfPoint = {
	at: string;
	panelCpu: number;
	agentCpu: number | null;
	panelRss: number;
	agentRss: number | null;
};

export type SelfView = {
	panel: SelfUsage;
	/** null when the agent did not answer, or is older than the panel (no figures). */
	agent: SelfUsage | null;
	dbBytes: number | null;
	walBytes: number | null;
	heavyRunning: number;
	heavyWaiting: number;
	pages: MinuteFigures;
	api: MinuteFigures;
	agentCalls: MinuteFigures;
	cache: { hits: number; misses: number; pct: number | null };
	dbCare: SettingValue<'db_care'> | null;
	uptime: UptimeQueue;
	/** The panel's own scheduled work: how many tasks, and those whose last run failed. */
	tasks: { count: number; failed: { task: string; error: string | null }[] };
	/** When the nightly care runs, `HH:MM`. */
	careTime: string;
	/** The last end of the panel and of the agent that nobody asked for; none: empty. */
	ends: ReturnType<typeof lastEnds>;
	/** The last 24 hours in 15-minute averages. */
	history: SelfPoint[];
};

const size = (path: string) =>
	stat(path).then(
		(s) => s.size,
		() => null
	);

const BUCKET_S = 15 * 60;
const KEEP_MS = 7 * 86_400_000;

/** The last day in 15-minute averages: averaged in SQL, a few dozen rows leave the database. */
export function selfHistory(db: Db = getDb(), now = Date.now()): SelfPoint[] {
	const since = new Date(now - 86_400_000).toISOString();
	// cast after the division: a bound number is a real in SQLite, the division would not floor
	const bucket = sql<number>`cast(cast(strftime('%s', ${selfSample.at}) as integer) / ${BUCKET_S} as integer)`;
	return db
		.select({
			bucket,
			panelCpu: sql<number>`round(avg(${selfSample.panelCpu}), 1)`,
			agentCpu: sql<number | null>`round(avg(${selfSample.agentCpu}), 1)`,
			panelRss: sql<number>`cast(avg(${selfSample.panelRss}) as integer)`,
			agentRss: sql<number | null>`cast(avg(${selfSample.agentRss}) as integer)`
		})
		.from(selfSample)
		.where(gte(selfSample.at, since))
		.groupBy(bucket)
		.orderBy(bucket)
		.all()
		.map(({ bucket: b, ...p }) => ({ at: new Date(b * BUCKET_S * 1000).toISOString(), ...p }));
}

export async function loadSelf(db: Db = getDb()): Promise<SelfView> {
	const file = config.DATABASE_URL;
	const [ping, dbBytes, walBytes] = await Promise.all([
		agent.call('agent.ping', {}, { timeoutMs: 3000 }).catch(() => null),
		size(file),
		size(`${file}-wal`)
	]);
	const heavy = heavyJobs();
	const states = scheduleStates(db);
	return {
		panel: selfUsage(),
		agent: ping?.usage ?? null,
		dbBytes,
		walBytes,
		heavyRunning: heavy.running,
		heavyWaiting: heavy.waiting,
		pages: pageTimes.lastMinute,
		api: apiTimes.lastMinute,
		agentCalls: agentCallTimes.lastMinute,
		cache: cacheHitRate(),
		dbCare: getSetting('db_care', db) ?? null,
		uptime: uptimeQueue(),
		tasks: {
			count: states.length,
			failed: states
				.filter((s) => s.status === 'failed')
				.map((s) => ({ task: s.task, error: s.error?.slice(0, 120) ?? null }))
		},
		careTime: getNightly(db).maintenance,
		ends: lastEnds(db),
		history: selfHistory(db)
	};
}

/**
 * Heavy work without its limits, or held back for workers a previous agent left: an alert, not only
 * a line in the agent's log.
 */
export function tellWorkers(state: 'limited' | 'unlimited' | 'waiting', db: Db = getDb()): void {
	const [unlimited, waiting] = (['unlimited', 'waiting'] as const).map((key) => () => {
		if (state !== key)
			return void resolve('agent.workers', key, { title: say('workers_limited') }, { db });
		fire(
			'agent.workers',
			key,
			{ severity: 'warning', title: say(`workers_${key}`), body: say(`workers_${key}_body`) },
			{ db }
		);
	});
	unlimited();
	waiting();
}

type AppLimit = NonNullable<OpResult<'agent.ping'>['appLimitsMissing']>[number];
const limitNames: Record<AppLimit, Said> = {
	cpu: say('limit_cpu'),
	memory: say('limit_memory'),
	pids: say('limit_pids')
};
/** The same for the apps: what the system does not hold them to, one of them may take whole. */
export function tellApps(missing: readonly AppLimit[], db: Db = getDb()): void {
	if (!missing.length)
		return void resolve('agent.workers', 'apps', { title: say('apps_limited') }, { db });
	fire(
		'agent.workers',
		'apps',
		{
			severity: 'warning',
			title: say('apps_unlimited'),
			body: say('apps_unlimited_body', {
				limits: missing.map((l) => limitNames[l]).reduce((a, b) => say('listed', { a, b }))
			})
		},
		{ db }
	);
}

/** Whether the last answer named a folder: an empty one after an empty one has nothing to close. */
let foldersOpen = true;
/**
 * App folders the agent could not bring to their safe layout: an alert for each, closed when the
 * folder is in order or the app is gone. Audit 2026-12-23: only the agent's log said so.
 */
export function tellFolders(apps: readonly string[], db: Db = getDb()): void {
	if (!apps.length && !foldersOpen) return;
	for (const app of apps)
		fire(
			'app.folder',
			app,
			{
				severity: 'warning',
				title: say('app_folder_open', { app }),
				body: say('app_folder_open_body')
			},
			{ db }
		);
	resolveMissing('app.folder', [...apps], (app) => say('app_folder_held', { app }), { db });
	foldersOpen = apps.length > 0;
}

/** The process id the agent answered under at the last look; null before the first. */
let agentPid: number | null = null;
/** Promises nobody handled, as counted at the last look: by the panel itself and by the agent. */
const unhandled: Record<Watched, number | null> = { panel: null, agent: null };
/** Forgets what the last look saw (tests). */
export function forgetSelf(): void {
	agentPid = null;
	unhandled.panel = unhandled.agent = null;
}

/**
 * A promise that was rejected with nothing handling it: the process went on (process-guard.mjs),
 * and the administrator hears of it once for each minute in which the count grew.
 */
export function tellUnhandled(who: Watched, count: number | undefined, db: Db = getDb()): void {
	if (count === undefined) return;
	const before = unhandled[who];
	unhandled[who] = count;
	// a count that fell: the process is a new one. What it counted before the first look of this
	// panel is told too when there is any: it happened while nobody was looking
	if (count <= (before === null || count < before ? 0 : before)) return;
	notify(
		'process.error',
		{
			key: who,
			severity: 'warning',
			title: say(`process_error_${who}`),
			body: say('process_error_body', { count })
		},
		{ db }
	);
}

/** One row for the minute just past; nothing in the first minute (no CPU figure yet). */
export async function sampleSelf(
	db: Db = getDb(),
	now = new Date(),
	write: (fn: () => void) => void = (fn) => fn()
): Promise<boolean> {
	const ping = await agent.call('agent.ping', {}, { timeoutMs: 3000 }).catch(() => null);
	if (ping?.workers) tellWorkers(ping.workers, db);
	if (ping?.appLimitsMissing) tellApps(ping.appLimitsMissing, db);
	if (ping) tellFolders(ping.unsecured ?? [], db);
	if (ping?.memoryEnds?.length) tellMemoryEnds(ping.memoryEnds, db);
	if (ping?.undone?.length) await tellUndone(ping.undone, { db, now });
	else if (ping)
		await reapplyVpn({ db, now }).catch((err: unknown) =>
			log.warn({ err }, 'the VPN rules that are owed were not looked at')
		);
	// the panel's own update, once it has ended: asked until there is an answer (one read of a
	// setting when there is nothing to ask)
	if (ping)
		await tellLastUpdate({ db, now }).catch((err: unknown) =>
			log.warn({ err }, 'the end of the last update was not read')
		);
	const panel = selfUsage();
	tellUnhandled('panel', panel.unhandled, db);
	tellUnhandled('agent', ping?.usage?.unhandled, db);
	// the panel has just started, or the agent is another process than a minute ago: was either of
	// them started again by systemd with nobody asking?
	if (ping && typeof ping.pid === 'number' && ping.pid !== agentPid) {
		const told = await lookForRestarts(db, now).catch((err: unknown) => {
			log.warn({ err: (err as Error).message }, 'restarts of the panel units not read');
			return null;
		});
		// not read: asked again at the next minute
		if (told !== null) agentPid = ping.pid;
		// a package upgrade that outlived the panel that started it is shown and guarded again
		await resumeUpgrade().catch((err: unknown) =>
			log.warn({ err: (err as Error).message }, 'a running package upgrade was not taken over')
		);
	}
	if (panel.cpuPct === null || panel.cpuPct === undefined) return false;
	const usage = ping?.usage ?? null;
	const at = new Date(Math.floor(now.getTime() / 60_000) * 60_000).toISOString();
	const row = {
		at,
		panelCpu: panel.cpuPct,
		panelRss: panel.rssBytes,
		agentCpu: usage?.cpuPct ?? null,
		agentRss: usage?.rssBytes ?? null
	};
	// with the records of this minute's light tasks, in their one write
	write(() => db.insert(selfSample).values(row).onConflictDoNothing().run());
	return true;
}

/** Rows past a week go, a slice at a time. */
export const pruneSelf = (db: Db = getDb(), now = Date.now()): Promise<number> =>
	deleteInChunks(db, selfSample, lt(selfSample.at, new Date(now - KEEP_MS).toISOString()));

let timer: ReturnType<typeof setInterval> | null = null;
export function startSelfSampler(): void {
	if (timer) return;
	let busy = false;
	timer = setInterval(() => {
		// one that waits for a slow agent longer than a minute is not joined by a second
		if (busy) return;
		busy = true;
		void sampleSelf(getDb(), new Date(), withLightRecords)
			.catch((err: unknown) => log.warn({ err: (err as Error).message }, 'self sample not written'))
			.finally(() => (busy = false));
	}, 60_000);
	timer.unref();
}
