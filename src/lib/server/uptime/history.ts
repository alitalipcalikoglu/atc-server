// What the looks add up to: the hours, the percentages and the lines of the charts.
import { newestBehindClock } from '#lib/server/db/ahead-of-clock.js';
import { deleteInChunks } from '#lib/server/db/chunked.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { uptimeGap, uptimeHour, uptimeSample } from '#lib/server/db/schema.js';
import { getMaintenance } from '#lib/server/platform/maintenance-settings.js';
import { effectiveInterval, listChecks } from '#lib/server/uptime/checks.js';
import { gapAfter } from '#lib/server/uptime/probe.js';
import { UPTIME_RANGES, type UptimeHistoryRange, type UptimeRange } from '#lib/uptime.js';
import { and, desc, eq, gt, gte, lt, sql } from 'drizzle-orm';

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
		const every = effectiveInterval(c);
		if (now.getTime() - last > gapAfter(every)) add(c.id, last + every * 60_000, now.getTime());
	}
	return out;
}

const HOUR = 3_600_000;
/** Longer than the longest check (30 s timeout) plus its wait in the queue. */
export const ROLLUP_GRACE_MS = 120_000;
const hourStart = (t: number): string => new Date(Math.floor(t / HOUR) * HOUR).toISOString();
/** A look and those left out before it, which failed as well (`skipped`). */
const looks = sql<number>`count(*) + sum(${uptimeSample.skipped})`;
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
		select ${uptimeSample.checkId}, ${hourOf}, ${looks}, sum(${uptimeSample.ok}),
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
	await deleteInChunks(db, uptimeHour, lt(uptimeHour.at, hoursCutoff(days, now)));
	await deleteInChunks(db, uptimeGap, lt(uptimeGap.toAt, hoursCutoff(days, now)));
}

/** Hour sums go a day after the kept days, so the longest range always has its first hours. */
export const hoursCutoff = (days: number, now: Date): string =>
	new Date(now.getTime() - (days + 1) * 86_400_000).toISOString();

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
 * Share of successful checks in each range, null when there was no check in it (one left out while
 * the target was down counts as failed). Exact: hours before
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
 * take a third of a second with 500 checks; every load and refresh of the page ran them again.
 * A check run by hand forgets them (`forgetPercents`).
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
				n: looks,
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
		.select({
			at: uptimeSample.at,
			ok: uptimeSample.ok,
			ms: uptimeSample.ms,
			skipped: uptimeSample.skipped
		})
		.from(uptimeSample)
		.where(and(eq(uptimeSample.checkId, id), gte(uptimeSample.at, rawSince)))
		.orderBy(uptimeSample.at)
		.all())
		add(r.at, 1 + r.skipped, r.ok ? 1 : 0, r.ok ? r.ms : 0);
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
