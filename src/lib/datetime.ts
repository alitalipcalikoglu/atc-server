// How the panel shows dates and times: one panel-wide preference (zone, date order, 12/24-hour
// clock) applied by every formatter in `format.ts`. Pure functions, usable on both sides.

export const DATE_STYLES = ['ymd', 'dmy', 'dmy_slash', 'mdy'] as const;
export type DateStyle = (typeof DATE_STYLES)[number];
export const CLOCKS = ['24', '12'] as const;
export type Clock = (typeof CLOCKS)[number];

export type DateTimePrefs = { zone: string; dateStyle: DateStyle; clock: Clock };

/** UTC, ISO date order, 24-hour clock: what the panel showed before the preference existed. */
export const DEFAULT_DATETIME_PREFS: DateTimePrefs = { zone: 'UTC', dateStyle: 'ymd', clock: '24' };

/** A sample instant for format previews (31 January, 13:05 UTC: day and month cannot be confused). */
export const SAMPLE_INSTANT = '2026-01-31T13:05:00.000Z';

export function validZone(zone: string): boolean {
	try {
		new Intl.DateTimeFormat('en-GB', { timeZone: zone });
		return true;
	} catch {
		return false;
	}
}

/** The zones a user can pick: UTC first, then everything the runtime knows. */
export function zoneOptions(): string[] {
	const all = Intl.supportedValuesOf('timeZone').filter((z) => z !== 'UTC');
	return ['UTC', ...all];
}

export type FormatOptions = {
	/** Include seconds. */
	seconds?: boolean;
	/** Append the short zone name ("UTC", "GMT+3"). */
	zoneName?: boolean;
	/** Only the time of day. */
	timeOnly?: boolean;
	/** Only the date. */
	dateOnly?: boolean;
};

/** An instant written in the preferred zone and style; an unknown zone falls back to UTC. */
export function formatInstant(iso: string, prefs: DateTimePrefs, opts: FormatOptions = {}): string {
	const d = new Date(iso);
	const timeZone = validZone(prefs.zone) ? prefs.zone : 'UTC';
	const twelve = prefs.clock === '12';
	const parts = new Intl.DateTimeFormat('en-GB', {
		timeZone,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: twelve ? 'numeric' : '2-digit',
		minute: '2-digit',
		second: '2-digit',
		hourCycle: twelve ? 'h12' : 'h23',
		timeZoneName: 'short'
	}).formatToParts(d);
	const get = (type: Intl.DateTimeFormatPartTypes): string =>
		parts.find((x) => x.type === type)?.value ?? '';
	const pad = (type: Intl.DateTimeFormatPartTypes): string => get(type).padStart(2, '0');
	const dates: Record<DateStyle, string> = {
		ymd: `${get('year')}-${pad('month')}-${pad('day')}`,
		dmy: `${pad('day')}.${pad('month')}.${get('year')}`,
		dmy_slash: `${pad('day')}/${pad('month')}/${get('year')}`,
		mdy: `${pad('month')}/${pad('day')}/${get('year')}`
	};
	if (opts.dateOnly) return dates[prefs.dateStyle];
	let time = `${twelve ? get('hour') : pad('hour')}:${pad('minute')}`;
	if (opts.seconds) time += `:${pad('second')}`;
	if (twelve) time += ` ${get('dayPeriod').toUpperCase()}`;
	const out = opts.timeOnly ? time : `${dates[prefs.dateStyle]} ${time}`;
	return opts.zoneName ? `${out} ${get('timeZoneName')}` : out;
}

/** The instant a clock on the wall of a zone shows `2026-12-28T13:05:30`; an unknown zone counts as UTC. */
export function wallInstant(text: string, zone: string): Date {
	const wall = Date.parse(`${text}Z`);
	const timeZone = validZone(zone) ? zone : 'UTC';
	const clock = new Intl.DateTimeFormat('en-US', {
		timeZone,
		hourCycle: 'h23',
		year: 'numeric',
		month: 'numeric',
		day: 'numeric',
		hour: 'numeric',
		minute: 'numeric',
		second: 'numeric'
	});
	const shown = (at: number): number => {
		const part = Object.fromEntries(
			clock.formatToParts(at).map((p) => [p.type, Number(p.value)])
		) as Record<'year' | 'month' | 'day' | 'hour' | 'minute' | 'second', number>;
		return Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute, part.second);
	};
	const offset = (at: number): number => shown(at) - at;
	// twice: the clocks may change between that moment and the first guess
	return new Date(wall - offset(wall - offset(wall)));
}
/** The instant a day (`2026-12-28`) begins in a zone. */
export const dayStart = (day: string, zone: string): Date => wallInstant(`${day}T00:00:00`, zone);
/** What a clock on the wall of a zone shows, as a date and time field takes it. */
export function wallText(at: Date, zone: string): string {
	const timeZone = validZone(zone) ? zone : 'UTC';
	return at.toLocaleString('sv-SE', { timeZone }).replace(' ', 'T');
}
