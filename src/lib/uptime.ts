// Uptime monitoring vocabulary shared by the server (src/lib/server/uptime.ts) and the pages.
import type { Tone } from '#lib/components/app/tone.js';

export const UPTIME_INTERVALS = [1, 5, 15] as const;
export const UPTIME_RANGES = ['24h', '7d', '30d'] as const;
export type UptimeRange = (typeof UPTIME_RANGES)[number];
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

type Target = { id: string; name: string; url: string };
/** What a new check can watch, with each one's own address. */
export type UptimeTargets = { sites: Target[]; apps: Target[] };
