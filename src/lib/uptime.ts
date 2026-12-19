// Uptime monitoring vocabulary shared by the server (src/lib/server/uptime.ts) and the pages.
import type { Tone } from '#lib/components/app/tone.js';

export const UPTIME_INTERVALS = [1, 5, 15] as const;
export const UPTIME_RANGES = ['24h', '7d', '30d'] as const;
export type UptimeRange = (typeof UPTIME_RANGES)[number];
export type UptimeState = 'unknown' | 'up' | 'down';

/** One check as the Sites › Monitoring tab shows it. */
export type UptimeView = {
	id: string;
	kind: 'site' | 'app';
	name: string;
	url: string;
	enabled: boolean;
	/** The target is on; a site that is not published is not checked. */
	targetOn: boolean;
	state: UptimeState;
	since: string | null;
	lastAt: string | null;
	lastMs: number | null;
	lastError: string | null;
	interval: number;
	timeoutSec: number;
	expectStatus: number | null;
	keyword: string | null;
	percent: Record<UptimeRange, number | null>;
};

export const uptimeTone = (v: Pick<UptimeView, 'enabled' | 'targetOn' | 'state'>): Tone =>
	!v.enabled || !v.targetOn
		? 'muted'
		: v.state === 'up'
			? 'ok'
			: v.state === 'down'
				? 'err'
				: 'info';
