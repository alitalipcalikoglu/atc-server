import * as m from '#lib/paraglide/messages.js';

export function formatDuration(seconds: number): string {
	const days = Math.floor(seconds / 86400);
	const hours = Math.floor((seconds % 86400) / 3600);
	const minutes = Math.floor((seconds % 3600) / 60);
	if (days > 0) return m.duration_days({ days, hours });
	if (hours > 0) return m.duration_hours({ hours, minutes });
	return m.duration_minutes({ minutes });
}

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

/** Date and time in UTC so server-rendered and client-rendered text agree (no hydration drift). */
export function formatDateTime(iso: string): string {
	const d = new Date(iso);
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
}

/** Wall-clock time in an IANA zone with its short offset name, e.g. "2026-12-15 14:29:05 GMT+3";
 *  an unknown zone falls back to UTC. */
export function formatZonedDateTime(iso: string, zone: string): string {
	const d = new Date(iso);
	let timeZone = zone;
	try {
		new Intl.DateTimeFormat('en-GB', { timeZone });
	} catch {
		timeZone = 'UTC';
	}
	const parts = new Intl.DateTimeFormat('en-GB', {
		timeZone,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		minute: '2-digit',
		second: '2-digit',
		hourCycle: 'h23',
		timeZoneName: 'short'
	}).formatToParts(d);
	const get = (type: Intl.DateTimeFormatPartTypes) =>
		(parts.find((x) => x.type === type)?.value ?? '').padStart(2, '0');
	return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')} ${get('timeZoneName')}`;
}

/** Like formatDateTime with seconds, for timestamps that change within a minute (last check). */
export function formatDateTimeSeconds(iso: string): string {
	const d = new Date(iso);
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${formatDateTime(iso).slice(0, -4)}:${pad(d.getUTCSeconds())} UTC`;
}

/** Transfer rate from bytes per second, e.g. "1.5 MB/s". */
export function formatRate(bytesPerSec: number): string {
	return `${formatBytes(bytesPerSec)}/s`;
}

/** Percentage with one decimal below 10, whole numbers above ("4.2%", "45%"). */
export function formatPercent(value: number): string {
	return `${Math.abs(value) < 10 ? (Math.round(value * 10) / 10).toFixed(1) : Math.round(value)}%`;
}

/** Time of day in UTC, "14:03:09". */
export function formatTime(iso: string): string {
	const d = new Date(iso);
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}
