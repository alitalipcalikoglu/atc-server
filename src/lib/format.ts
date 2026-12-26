import { dateTimePrefs } from './datetime-prefs.svelte.js';
import { formatInstant } from './datetime.js';

import { getLocale } from '#lib/paraglide/runtime.js';
import * as m from '#lib/paraglide/messages.js';

export function formatDuration(seconds: number): string {
	const days = Math.floor(seconds / 86400);
	const hours = Math.floor((seconds % 86400) / 3600);
	const minutes = Math.floor((seconds % 3600) / 60);
	if (days > 0) return m.duration_days({ days, hours });
	if (hours > 0) return m.duration_hours({ hours, minutes });
	return m.duration_minutes({ minutes });
}

/** How long a run took: seconds below a minute, then the shared duration wording. */
export const runLength = (seconds: number | null): string =>
	seconds === null
		? m.backup_duration_none()
		: seconds < 60
			? m.backup_duration_seconds({ seconds })
			: formatDuration(seconds);

export function formatBytes(bytes: number): string {
	const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
	let value = bytes;
	let i = 0;
	while (value >= 1024 && i < units.length - 1) {
		value /= 1024;
		i++;
	}
	return `${value >= 10 || i === 0 ? Math.round(value) : value.toFixed(1)} ${units[i]}`;
}

/** A count or an amount, up to two decimals, as the language writes it. */
export const formatNumber = (value: number): string =>
	new Intl.NumberFormat(getLocale(), { maximumFractionDigits: 2 }).format(value);

/** Date and time in the panel's preferred zone and style (settings › general), e.g.
 *  "2026-12-15 14:29 UTC". Server and client share the preference, so hydration never drifts. */
export function formatDateTime(iso: string): string {
	return formatInstant(iso, dateTimePrefs(), { zoneName: true });
}

/**
 * A calendar day ("2027-06-01", or the day of a whole time in UTC) in the preferred date order; no
 * zone can shift it. A whole time given here broke the page: the Server tab of the mail did not open
 * once its certificate was an authority's.
 */
export function formatDate(day: string): string {
	return formatInstant(
		`${day.slice(0, 10)}T00:00:00Z`,
		{ ...dateTimePrefs(), zone: 'UTC' },
		{ dateOnly: true }
	);
}

/** The wall-clock time of a given zone (the server's own clock), with seconds and the zone name;
 *  the date order and 12/24-hour clock still follow the preference. */
export function formatZonedDateTime(iso: string, zone: string): string {
	return formatInstant(iso, { ...dateTimePrefs(), zone }, { seconds: true, zoneName: true });
}

/** Like formatDateTime with seconds, for timestamps that change within a minute (last check). */
export function formatDateTimeSeconds(iso: string): string {
	return formatInstant(iso, dateTimePrefs(), { seconds: true, zoneName: true });
}

/** Transfer rate from bytes per second, e.g. "1.5 MB/s". */
export function formatRate(bytesPerSec: number): string {
	return `${formatBytes(bytesPerSec)}/s`;
}

/** Percentage with one decimal below 10, whole numbers above ("4.2%", "45%"). */
export function formatPercent(value: number): string {
	return `${Math.abs(value) < 10 ? (Math.round(value * 10) / 10).toFixed(1) : Math.round(value)}%`;
}

/** Time of day with seconds in the preferred zone, "14:03:09" (or "2:03:09 PM"). */
export function formatTime(iso: string): string {
	return formatInstant(iso, dateTimePrefs(), { seconds: true, timeOnly: true });
}
