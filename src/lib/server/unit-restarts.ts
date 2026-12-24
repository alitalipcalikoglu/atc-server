// The panel or the agent ended without anybody asking and systemd started it again: an alert, and
// the reason on the Server page. Before, a panel killed for its memory every night came back by
// itself and nobody heard of it; what it was doing (a backup, a deploy) had simply stopped (audit
// 2026-12-23).
//
// systemd counts the starts it made by itself (`NRestarts`); a restart somebody asked for, an update
// included, is not among them. The count is read when the panel has just started and when the agent
// answers under another process id than a minute before, so on a quiet server it is never read.
import { agent } from '#lib/server/agent/client.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { notify } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import { getSetting, setSetting } from '#lib/server/settings.js';

export const WATCHED = { 'atc-panel.service': 'panel', 'atc-agent.service': 'agent' } as const;
export type Watched = (typeof WATCHED)[keyof typeof WATCHED];

/** systemd's words for an end that have a sentence of their own; the others are shown as they are. */
const REASONS = {
	'oom-kill': 'process_end_oom',
	'exit-code': 'process_end_error',
	signal: 'process_end_signal',
	killed: 'process_end_signal',
	'core-dump': 'process_end_signal',
	timeout: 'process_end_timeout',
	watchdog: 'process_end_timeout',
	exit: 'process_end_exit'
} as const;
export type EndText = (typeof REASONS)[keyof typeof REASONS] | 'process_end_other';
/** The sentence for a reason. */
export const endText = (reason: string | null): EndText =>
	reason !== null && Object.hasOwn(REASONS, reason)
		? REASONS[reason as keyof typeof REASONS]
		: 'process_end_other';

/**
 * Asks the agent how often the units were started again by themselves and tells about every start
 * that is new since the last look. Returns who was told about.
 */
export async function lookForRestarts(db: Db = getDb(), now = new Date()): Promise<Watched[]> {
	const answer = await agent.call(
		'system.unitRestarts',
		{ units: Object.keys(WATCHED) },
		{ timeoutMs: 20_000 }
	);
	const seen = getSetting('unit_restarts', db);
	const counts: Record<string, number> = {};
	const told: Watched[] = [];
	const ends = { ...(getSetting('unit_ends', db) ?? {}) };
	for (const u of answer.units) {
		if (!(u.unit in WATCHED)) continue;
		const who = WATCHED[u.unit as keyof typeof WATCHED];
		counts[u.unit] = u.restarts;
		// the count starts at 0 with every boot. The first look ever tells nothing: what happened
		// before this was watched is no news
		const before =
			seen === undefined ? u.restarts : seen.boot === answer.boot ? (seen.counts[u.unit] ?? 0) : 0;
		if (u.restarts <= before) continue;
		const at = u.at ?? now.toISOString();
		const text = endText(u.reason);
		ends[who] = { at, reason: u.reason, restarts: u.restarts };
		notify(
			'process.restarted',
			{
				key: who,
				severity: u.reason === 'oom-kill' ? 'critical' : 'warning',
				title: say(`process_restarted_${who}`),
				body:
					text === 'process_end_other'
						? say(text, { reason: u.reason ?? '?', count: u.restarts })
						: say(text, { count: u.restarts })
			},
			{ db }
		);
		told.push(who);
	}
	const same =
		seen !== undefined &&
		seen.boot === answer.boot &&
		Object.keys(counts).every((unit) => seen.counts[unit] === counts[unit]);
	if (!same) setSetting('unit_restarts', { boot: answer.boot, counts }, db);
	if (told.length > 0) setSetting('unit_ends', ends, db);
	return told;
}

/** The last end of each that nobody asked for, for the Server page; none: an empty list. */
export function lastEnds(
	db: Db = getDb()
): { who: Watched; at: string; reason: string | null; text: EndText }[] {
	const ends = getSetting('unit_ends', db) ?? {};
	return (Object.values(WATCHED) as Watched[]).flatMap((who) => {
		const end = ends[who];
		return end ? [{ who, at: end.at, reason: end.reason, text: endText(end.reason) }] : [];
	});
}
