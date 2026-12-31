// What the looks add up to: the hours, the percentages and the lines of the charts.
import { newestBehindClock } from '#lib/server/db/ahead-of-clock.js';
import { deleteInChunks } from '#lib/server/db/chunked.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { uptimeCheck, uptimeGap, uptimeHour, uptimeSample } from '#lib/server/db/schema.js';
import { getMaintenance } from '#lib/server/platform/maintenance-settings.js';
import {
	effectiveInterval,
	getCheck,
	listChecks,
	type UptimeCheckRow
} from '#lib/server/uptime/checks.js';
import { gapAfter } from '#lib/server/uptime/probe.js';
import { UPTIME_RANGES, type UptimeHistoryRange, type UptimeRange } from '#lib/uptime.js';
import { and, desc, eq, gt, gte, lt, sql } from 'drizzle-orm';

/** How much of a range no look of a check stands for, in milliseconds. */
export type Unseen = {
	/** Nothing is known of it: the panel was off, or this server's DNS; the open stretch too. */
	unmeasured: number;
	/** The target was down and silent and was asked less often: taken for down. */
	assumed: number;
};
/** From when on the samples of a check are of the address and the answer it asks for now. */
const since = (c: Pick<UptimeCheckRow, 'historyFrom'>, from: number): number =>
	Math.max(from, c.historyFrom ? Date.parse(c.historyFrom) : 0);

export function unseenIn(
	range: UptimeHistoryRange,
	db: Db = getDb(),
	now = new Date(),
	rows: readonly UptimeCheckRow[] = listChecks(db)
): Map<string, Unseen> {
	const from = now.getTime() - RANGE_MS[range];
	const out = new Map<string, Unseen>();
	const checks = new Map(rows.map((c) => [c.id, c]));
	const add = (id: string, a: number, b: number, kind: keyof Unseen) => {
		const c = checks.get(id);
		const ms = c ? Math.min(b, now.getTime()) - Math.max(a, since(c, from)) : 0;
		if (ms <= 0) return;
		const v = out.get(id) ?? { unmeasured: 0, assumed: 0 };
		v[kind] += ms;
		out.set(id, v);
	};
	for (const g of db
		.select()
		.from(uptimeGap)
		.where(gt(uptimeGap.toAt, new Date(from).toISOString()))
		.all())
		add(g.checkId, Date.parse(g.fromAt), Date.parse(g.toAt), g.down ? 'assumed' : 'unmeasured');
	for (const c of checks.values()) {
		if (!c.measuredAt || !c.enabled || !c.targetOn) continue;
		const last = Date.parse(c.measuredAt);
		const every = effectiveInterval(c);
		if (now.getTime() - last > gapAfter(every))
			// (as it is written down once a look comes: probe.ts, noteGap)
			add(
				c.id,
				last + (every - c.intervalMin) * 60_000,
				now.getTime() - c.intervalMin * 60_000,
				'unmeasured'
			);
	}
	return out;
}

const HOUR = 3_600_000;
/** Longer than the longest check (30 s timeout) plus its wait in the queue. */
export const ROLLUP_GRACE_MS = 120_000;
const hourStart = (t: number): string => new Date(Math.floor(t / HOUR) * HOUR).toISOString();
/** Only what was measured since the check asks what it asks now (`historyFrom`). */
const sampleCounts = sql`${uptimeSample.at} >= coalesce(${uptimeCheck.historyFrom}, '')`;
const hourCounts = sql`${uptimeHour.at} >= coalesce(substr(${uptimeCheck.historyFrom}, 1, 13), '')`;
const okSecs = sql<number>`sum(case when ${uptimeSample.ok} then ${uptimeSample.secs} else 0 end)`;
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
	db.run(sql`insert or ignore into ${uptimeHour} (check_id, at, n, ok, ms_sum, secs, ok_secs)
		select ${uptimeSample.checkId}, ${hourOf}, count(*), sum(${uptimeSample.ok}),
			sum(case when ${uptimeSample.ok} then ${uptimeSample.ms} else 0 end),
			sum(${uptimeSample.secs}), ${okSecs}
		from ${uptimeSample} inner join ${uptimeCheck} on ${uptimeCheck.id} = ${uptimeSample.checkId}
		where ${sampleCounts} and ${uptimeSample.at} >= ${from} and ${uptimeSample.at} < ${current}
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

/** The page's own percents hold this long: checks run once a minute, and each adds one sample. */
export const PERCENTS_KEEP_MS = 20_000;
let percentsKept: { at: number; of: string; value: ReturnType<typeof uptimePercents> } | null =
	null;
/** Which checks there are and since when their figures count: with another answer nothing kept holds. */
const figuresOf = (db: Db): string =>
	JSON.stringify(
		db
			.select({ id: uptimeCheck.id, from: uptimeCheck.historyFrom })
			.from(uptimeCheck)
			.orderBy(uptimeCheck.id)
			.all()
	);
/**
 * The percents of the panel's database for the Uptime page. The sums run on the main thread and
 * take a third of a second with 500 checks; every load and refresh of the page ran them again.
 * A check run by hand forgets them (`forgetPercents`), and so does one that asks something else now.
 */
export function uptimePercentsKept(
	now = Date.now(),
	read: () => ReturnType<typeof uptimePercents> = () => uptimePercents(getDb(), new Date(now)),
	of = figuresOf(getDb())
): ReturnType<typeof uptimePercents> {
	if (
		!percentsKept ||
		percentsKept.of !== of ||
		now - percentsKept.at >= PERCENTS_KEEP_MS ||
		now < percentsKept.at
	)
		percentsKept = { at: now, of, value: read() };
	return percentsKept.value;
}
export const forgetPercents = (): void => void (percentsKept = null);
type Sum = { checkId: string; n: number; ok: number };
/** The summed hours of each range as last read, and what they were read for. */
const hourSums = new WeakMap<Db, Map<string, { of: string; rows: Sum[] }>>();
/**
 * The finished hours of a range, per check. They change once an hour, and reading them was nearly
 * the whole cost of the percents (300 ms with 500 checks), paid again every twenty seconds.
 */
function summedHours(
	range: UptimeRange,
	firstHour: string,
	boundary: string,
	checks: string,
	db: Db
) {
	const of = `${firstHour} ${boundary} ${checks}`;
	const kept = hourSums.get(db) ?? new Map<string, { of: string; rows: Sum[] }>();
	hourSums.set(db, kept);
	const known = kept.get(range);
	if (known?.of === of) return known.rows;
	const rows = db
		.select({
			checkId: uptimeHour.checkId,
			n: sql<number>`sum(${uptimeHour.secs})`,
			ok: sql<number>`sum(${uptimeHour.okSecs})`
		})
		.from(uptimeHour)
		.innerJoin(uptimeCheck, eq(uptimeCheck.id, uptimeHour.checkId))
		.where(and(hourCounts, gte(uptimeHour.at, firstHour), lt(uptimeHour.at, boundary)))
		.groupBy(uptimeHour.checkId)
		.all();
	kept.set(range, { of, rows });
	return rows;
}

/**
 * Share of the time in each range the target answered, null when there was no check in it. Each look
 * stands for its own time, so a change of the interval gives neither period more weight; the time a
 * silent target was asked less often counts as down. Exact: hours before
 * `summedUntil` from their sums, the rest from the samples. The day starts exactly 24 hours ago (its
 * samples are kept); the week and the month start at the top of the hour that began 7 or 30 days
 * ago (the samples of that time are gone, and a share of an hour's sum would be a guess). The cost
 * follows the number of checks and hours, never how often the checks ran.
 */
export function uptimePercents(db: Db, now: Date): Map<string, Record<UptimeRange, number | null>> {
	const out = new Map<string, Record<UptimeRange, number | null>>();
	const boundary = summedUntil(db);
	const bound = Date.parse(boundary);
	const checks = listChecks(db);
	const figures = figuresOf(db);
	const rawFrom = now.getTime() - KEEP_RAW_DAYS * 86_400_000;
	const samples = (from: number, to: number | null) =>
		db
			.select({
				checkId: uptimeSample.checkId,
				n: sql<number>`sum(${uptimeSample.secs})`,
				ok: okSecs
			})
			.from(uptimeSample)
			.innerJoin(uptimeCheck, eq(uptimeCheck.id, uptimeSample.checkId))
			.where(
				and(
					sampleCounts,
					gte(uptimeSample.at, new Date(from).toISOString()),
					...(to === null ? [] : [lt(uptimeSample.at, new Date(to).toISOString())])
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
			for (const r of summedHours(range, new Date(firstHour).toISOString(), boundary, figures, db))
				add(r.checkId, r.n, r.ok);
		}
		for (const r of samples(Math.max(start, bound), null)) add(r.checkId, r.n, r.ok);
		for (const [id, { assumed }] of unseenIn(range, db, now, checks))
			if (assumed && sums.has(id)) add(id, assumed / 1000, 0);
		for (const [id, v] of sums) {
			const entry = out.get(id) ?? { '24h': null, '7d': null, '30d': null };
			entry[range] = v.n > 0 ? Math.round((v.ok / v.n) * 10_000) / 100 : null;
			out.set(id, entry);
		}
	}
	return out;
}

export type UptimePoint = { at: string; ms: number; up: number };

/** The points of a range and the share of its checks that succeeded; null when there was none. */
export function uptimeRange(
	id: string,
	range: UptimeHistoryRange,
	db: Db = getDb(),
	now = new Date()
): {
	points: UptimePoint[];
	percent: number | null;
	unmeasuredMs: number;
	assumedMs: number;
	/** What is shown before this was put together from an older record (an upgrade), not measured so. */
	estimatedUntil: string | null;
} {
	const size = BUCKET_MS[range];
	const check = getCheck(id, db);
	const from = check?.historyFrom ?? '';
	const guessed = check?.estimatedUntil ?? null;
	const buckets = new Map<number, { secs: number; okSecs: number; ok: number; ms: number }>();
	const add = (at: string, secs: number, okSecs: number, ok: number, ms: number) => {
		const key = Math.floor(Date.parse(at) / size) * size;
		const b = buckets.get(key) ?? { secs: 0, okSecs: 0, ok: 0, ms: 0 };
		b.secs += secs;
		b.okSecs += okSecs;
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
					gte(uptimeHour.at, from.slice(0, 13)),
					gte(uptimeHour.at, hourStart(now.getTime() - RANGE_MS[range])),
					lt(uptimeHour.at, current)
				)
			)
			.orderBy(uptimeHour.at)
			.all())
			add(h.at, h.secs, h.okSecs, h.ok, h.msSum);
	for (const r of db
		.select({
			at: uptimeSample.at,
			ok: uptimeSample.ok,
			ms: uptimeSample.ms,
			secs: uptimeSample.secs
		})
		.from(uptimeSample)
		.where(
			and(eq(uptimeSample.checkId, id), gte(uptimeSample.at, from), gte(uptimeSample.at, rawSince))
		)
		.orderBy(uptimeSample.at)
		.all())
		add(r.at, r.secs, r.ok ? r.secs : 0, r.ok ? 1 : 0, r.ok ? r.ms : 0);
	// The time taken for down is in the line as it is in the percentage: with it only in the second,
	// the chart was brighter than the number above it
	const begin = Math.max(now.getTime() - RANGE_MS[range], from ? Date.parse(from) : 0);
	for (const g of db
		.select()
		.from(uptimeGap)
		.where(
			and(
				eq(uptimeGap.checkId, id),
				eq(uptimeGap.down, true),
				gt(uptimeGap.toAt, new Date(begin).toISOString())
			)
		)
		.all()) {
		const end = Math.min(Date.parse(g.toAt), now.getTime());
		for (let at = Math.max(Date.parse(g.fromAt), begin); at < end;) {
			const next = Math.min(end, (Math.floor(at / size) + 1) * size);
			add(new Date(at).toISOString(), (next - at) / 1000, 0, 0, 0);
			at = next;
		}
	}
	const points = [...buckets.entries()]
		.sort((a, b) => a[0] - b[0])
		.map(([key, b]) => ({
			at: new Date(key).toISOString(),
			ms: b.ok > 0 ? Math.round(b.ms / b.ok) : 0,
			up: b.secs > 0 ? Math.round((b.okSecs / b.secs) * 100) : 0
		}));
	const unseen = unseenIn(range, db, now).get(id) ?? { unmeasured: 0, assumed: 0 };
	let all = 0;
	let ok = 0;
	for (const b of buckets.values()) {
		all += b.secs;
		ok += b.okSecs;
	}
	return {
		points,
		percent: buckets.size > 0 && all > 0 ? Math.round((ok / all) * 10_000) / 100 : null,
		unmeasuredMs: unseen.unmeasured,
		assumedMs: unseen.assumed,
		estimatedUntil: guessed && points[0] && points[0].at < guessed ? guessed : null
	};
}
