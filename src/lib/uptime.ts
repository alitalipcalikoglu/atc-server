// Uptime monitoring vocabulary shared by the server (src/lib/server/uptime.ts) and the pages.
import type { Tone } from '#lib/components/app/tone.js';
import * as m from '#lib/paraglide/messages.js';

/** How often a monitor can run, in minutes: from every minute to once a day. */
export const UPTIME_INTERVALS = [1, 5, 15, 30, 60, 240, 720, 1440] as const;
/** Failed tries in a row after which a monitor counts as not responding. */
export const UPTIME_DOWN_AFTER = [1, 2, 3, 4, 5] as const;

/** "Every 5 minutes", "Every 4 hours": whole hours are said in hours. */
export const uptimeIntervalLabel = (minutes: number): string =>
	minutes >= 60 && minutes % 60 === 0
		? m.uptime_interval_hours({ hours: minutes / 60 })
		: m.uptime_interval_option({ minutes });

/**
 * How long an outage can go unreported: a monitor counts as not responding after `downAfter`
 * failed tries in a row, so up to that many intervals.
 */
export function uptimeAlertDelay(minutes: number, downAfter = 2): string {
	const total = minutes * downAfter;
	if (total < 60) return m.uptime_delay_minutes({ minutes: total });
	if (total < 48 * 60) return m.uptime_delay_hours({ hours: total / 60 });
	return m.uptime_delay_days({ days: total / 1440 });
}
export const UPTIME_RANGES = ['24h', '7d', '30d'] as const;
export type UptimeRange = (typeof UPTIME_RANGES)[number];
/** What the history window offers: longer ones too, once the panel keeps that much. */
export const UPTIME_HISTORY_RANGES = [...UPTIME_RANGES, '90d', '365d'] as const;
export type UptimeHistoryRange = (typeof UPTIME_HISTORY_RANGES)[number];
const RANGE_DAYS: Record<UptimeHistoryRange, number> = {
	'24h': 1,
	'7d': 7,
	'30d': 30,
	'90d': 90,
	'365d': 365
};
/** The ranges with data of their own when `keepDays` days are kept. */
export const keptRanges = (keepDays: number): UptimeHistoryRange[] =>
	UPTIME_HISTORY_RANGES.filter((_, i) => {
		const shorter = UPTIME_HISTORY_RANGES[i - 1];
		return !shorter || RANGE_DAYS[shorter] < keepDays;
	});
export type UptimeState = 'unknown' | 'up' | 'down';

/** One check as the Sites › Monitoring tab shows it. */
export type UptimeKind = 'site' | 'app' | 'url';
export const UPTIME_KINDS: readonly UptimeKind[] = ['site', 'app', 'url'];
export type UptimeView = {
	id: string;
	kind: UptimeKind;
	name: string;
	/** The watched site's or app's name; null for an address. */
	target: string | null;
	url: string;
	/** The user set the address (it does not follow the target). */
	urlCustom: boolean;
	enabled: boolean;
	/** The target is on; a site that is not published is not checked. */
	targetOn: boolean;
	state: UptimeState;
	since: string | null;
	lastAt: string | null;
	lastMs: number | null;
	lastError: string | null;
	interval: number;
	downAfter: number;
	timeoutSec: number;
	expectStatus: number | null;
	keyword: string | null;
	percent: Record<UptimeRange, number | null>;
	/** How long in the last day the monitor was on but could not measure, in ms. */
	unmeasuredMs: number;
	/** The last run says nothing about the target (the server's DNS did not answer). */
	unmeasuredNow: boolean;
};

export const uptimeTone = (v: Pick<UptimeView, 'enabled' | 'targetOn' | 'state'>): Tone =>
	!v.enabled || !v.targetOn
		? 'muted'
		: v.state === 'up'
			? 'ok'
			: v.state === 'down'
				? 'err'
				: 'info';

type Target = { id: string; name: string; url: string };
/** What a new check can watch, with each one's own address. */
export type UptimeTargets = { sites: Target[]; apps: Target[] };
