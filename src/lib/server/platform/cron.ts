// Five-field cron (minute hour day-of-month month day-of-week) matched against local wall-clock
// time once a minute. Supports `*`, lists, ranges and steps; no names, no seconds. DST: a repeated
// hour matches twice, so the scheduler keys runs by the wall-clock minute it matched to avoid
// doubles; the minutes of a skipped hour are no time of any day, and `skippedMatch` finds what
// was due in them so that it runs right after the jump (as cron does).
export type CronField = Set<number>;
export type Cron = {
	minute: CronField;
	hour: CronField;
	dom: CronField;
	month: CronField;
	dow: CronField;
	/** The field starts with a star. */
	domAny: boolean;
	dowAny: boolean;
};

function parseField(src: string, min: number, max: number): { set: CronField; any: boolean } {
	const set = new Set<number>();
	for (const part of src.split(',')) {
		const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part.trim());
		if (!m) throw new Error(`bad cron field "${src}"`);
		const step = m[2] ? Number(m[2]) : 1;
		if (step < 1) throw new Error(`bad cron step "${src}"`);
		let lo = min;
		let hi = max;
		if (m[1] !== '*') {
			const [a, b] = m[1].split('-').map(Number);
			lo = a!;
			hi = b ?? (m[2] ? max : a);
		}
		if (lo < min || hi > max || lo > hi) throw new Error(`cron value out of range "${src}"`);
		for (let v = lo; v <= hi; v += step) set.add(v);
	}
	// cron asks for the first character only: `*/2` in one day field and a weekday in the other must
	// both match, as with a bare star. Taken for "either", a line moved to the panel ran on more days
	// than it had in the crontab
	return { set, any: src.trim().startsWith('*') };
}

export function parseCron(expr: string): Cron {
	const parts = expr.trim().split(/\s+/);
	if (parts.length !== 5) throw new Error('cron needs 5 fields');
	const minute = parseField(parts[0], 0, 59);
	const hour = parseField(parts[1], 0, 23);
	const dom = parseField(parts[2], 1, 31);
	const month = parseField(parts[3], 1, 12);
	const dow = parseField(parts[4], 0, 7);
	if (dow.set.has(7)) dow.set.add(0);
	return {
		minute: minute.set,
		hour: hour.set,
		dom: dom.set,
		month: month.set,
		dow: dow.set,
		domAny: dom.any,
		dowAny: dow.any
	};
}

export function isValidCron(expr: string): boolean {
	try {
		parseCron(expr);
		return true;
	} catch {
		return false;
	}
}

/** A minute as a clock on the wall shows it. */
type Wall = { minute: number; hour: number; date: number; month: number; day: number };

/** Vixie semantics: when neither day field starts with a star, either one matching is enough. */
function dayMatches(c: Cron, date: number, day: number): boolean {
	const domOk = c.dom.has(date);
	const dowOk = c.dow.has(day);
	return c.domAny || c.dowAny ? domOk && dowOk : domOk || dowOk;
}

const wallMatches = (c: Cron, w: Wall): boolean =>
	c.minute.has(w.minute) &&
	c.hour.has(w.hour) &&
	c.month.has(w.month) &&
	dayMatches(c, w.date, w.day);

export function cronMatches(c: Cron, d: Date): boolean {
	return wallMatches(c, {
		minute: d.getMinutes(),
		hour: d.getHours(),
		date: d.getDate(),
		month: d.getMonth() + 1,
		day: d.getDay()
	});
}

/** The longest jump of the clock taken for summer time; a longer one is another time zone. */
export const DST_JUMP_MAX_MIN = 120;

/**
 * Whether the cron names a minute the clock on the wall skipped right before `d`: where the clocks
 * go forward at 03:00, there is no 03:00 to 03:59 that night, and what was due then never
 * matched (the nightly backup at 03:00, once a year, in every zone that jumps at three; audit
 * 2026-12-23). True for the first minute after the jump only.
 */
export function skippedMatch(c: Cron, d: Date): boolean {
	const before = new Date(d.getTime() - 60_000);
	const jump = before.getTimezoneOffset() - d.getTimezoneOffset();
	if (jump <= 0 || jump > DST_JUMP_MAX_MIN) return false;
	// the wall time of `d` as if it were UTC: minutes can be counted back on it without a zone
	const wall = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes());
	for (let back = 1; back <= jump; back++) {
		const w = new Date(wall - back * 60_000);
		if (
			wallMatches(c, {
				minute: w.getUTCMinutes(),
				hour: w.getUTCHours(),
				date: w.getUTCDate(),
				month: w.getUTCMonth() + 1,
				day: w.getUTCDay()
			})
		)
			return true;
	}
	return false;
}

/** 29 February on one weekday comes back after 40 years at most; what is not found in them never is. */
const HORIZON_YEARS = 40;

/**
 * Next wall-clock minute (after `from`) that matches; null when there is none, as on 31 February.
 * Months, days and hours that do not match are stepped over whole: minute by minute, a yearly task
 * took a tenth of a second for its next dates, and one of 29 February had none in most years.
 * A minute the clock on the wall shows twice counts once, as for the scheduler.
 */
export function nextRun(c: Cron, from = new Date()): Date | null {
	let t = (Math.floor(from.getTime() / 60_000) + 1) * 60_000;
	const last = from.getFullYear() + HORIZON_YEARS;
	/** To the start of a later month, day or hour. */
	const skipTo = (d: Date): void => void (t = Math.max(d.getTime(), t + 60_000));
	for (;;) {
		const d = new Date(t);
		const [year, month, date, hour] = [d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()];
		if (year > last) return null;
		if (!c.month.has(month + 1)) skipTo(new Date(year, month + 1, 1));
		else if (!dayMatches(c, date, d.getDay())) skipTo(new Date(year, month, date + 1));
		else if (!c.hour.has(hour)) skipTo(new Date(year, month, date, hour + 1));
		else if (
			c.minute.has(d.getMinutes()) &&
			// the second time of an hour that comes twice: its name stands for the first one
			new Date(year, month, date, hour, d.getMinutes()).getTime() === t
		)
			return d;
		else t += 60_000;
	}
}

/** Hours between the next two runs; null when there are none. */
export function hoursBetween(c: Cron, from = new Date()): number | null {
	const first = nextRun(c, from);
	const second = first && nextRun(c, first);
	return first && second ? (second.getTime() - first.getTime()) / 3_600_000 : null;
}

/** The key a scheduler stores to run a matched minute once: local date + time without seconds. */
export const minuteKey = (d: Date) =>
	`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
