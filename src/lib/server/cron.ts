// Five-field cron (minute hour day-of-month month day-of-week) matched against local wall-clock
// time once a minute. Supports `*`, lists, ranges and steps; no names, no seconds. DST: a skipped
// hour's minutes never match and a repeated hour matches twice, so the scheduler keys runs by the
// wall-clock minute it matched to avoid doubles.
export type CronField = Set<number>;
export type Cron = {
	minute: CronField;
	hour: CronField;
	dom: CronField;
	month: CronField;
	dow: CronField;
	domAny: boolean;
	dowAny: boolean;
};

function parseField(src: string, min: number, max: number): { set: CronField; any: boolean } {
	const set = new Set<number>();
	let any = false;
	for (const part of src.split(',')) {
		const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part.trim());
		if (!m) throw new Error(`bad cron field "${src}"`);
		const step = m[2] ? Number(m[2]) : 1;
		if (step < 1) throw new Error(`bad cron step "${src}"`);
		let lo = min;
		let hi = max;
		if (m[1] === '*') any = step === 1 && any !== false ? true : any || step === 1;
		else {
			const [a, b] = m[1].split('-').map(Number);
			lo = a!;
			hi = b ?? (m[2] ? max : a);
		}
		if (lo < min || hi > max || lo > hi) throw new Error(`cron value out of range "${src}"`);
		for (let v = lo; v <= hi; v += step) set.add(v);
	}
	return { set, any: any && src.trim() === '*' };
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

/** Vixie semantics: when both day fields are restricted, either one matching is enough. */
export function cronMatches(c: Cron, d: Date): boolean {
	if (!c.minute.has(d.getMinutes()) || !c.hour.has(d.getHours()) || !c.month.has(d.getMonth() + 1))
		return false;
	const domOk = c.dom.has(d.getDate());
	const dowOk = c.dow.has(d.getDay());
	if (c.domAny && c.dowAny) return true;
	if (c.domAny) return dowOk;
	if (c.dowAny) return domOk;
	return domOk || dowOk;
}

/** Next wall-clock minute (after `from`) that matches, within a year; null when none. */
export function nextRun(c: Cron, from = new Date()): Date | null {
	const d = new Date(from);
	d.setSeconds(0, 0);
	d.setMinutes(d.getMinutes() + 1);
	for (let i = 0; i < 366 * 24 * 60; i++) {
		if (cronMatches(c, d)) return d;
		d.setMinutes(d.getMinutes() + 1);
	}
	return null;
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
