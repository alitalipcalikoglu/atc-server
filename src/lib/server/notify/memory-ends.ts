// The agent ended an app or a container because the server had no memory left
// (agent/src/memory-watch.ts), or the kernel a process of an app at its own limit: told once each, at the look of the next minute.
import { storedList } from '#lib/server/platform/stored-list.js';
import { formatBytes } from '#lib/format.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { notify } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import type { OpResult } from '#lib/shared/agent/ops.js';

type End = NonNullable<OpResult<'agent.ping'>['memoryEnds']>[number];

const bodyOf = (e: End) => {
	const used = formatBytes(e.bytes);
	if (e.unknown) return say('memory_unknown_body', { free: formatBytes(e.freeBytes) });
	if (e.work) return say('memory_work_body', { free: formatBytes(e.freeBytes), used });
	if (e.ownLimit) return say('memory_app_limit_body', { used });
	const what = e.stopped
		? 'memory_ended_stopped'
		: e.stopFailed
			? 'memory_ended_not_stopped'
			: 'memory_ended_body';
	return say(what, { free: formatBytes(e.freeBytes), used });
};

const titleOf = (e: End) => {
	if (e.unknown) return say('memory_unknown');
	if (e.work) return say('memory_work');
	return say(e.ownLimit ? 'memory_app_limit' : 'memory_ended', { name: e.name });
};

const markOf = (e: End): string => `${e.at} ${e.name}`;
/**
 * Whether an end was told: by what each was, not by "newer than the last one". With the clock set
 * back, nothing that ended for hours was newer, and it was told nowhere. A panel of before left the
 * time of the last one.
 */
function wasTold(stored: string): (e: End) => boolean {
	const marks = storedList(stored, () => []);
	return stored === '' || stored.startsWith('[')
		? (e) => marks.includes(markOf(e))
		: (e) => e.at <= stored;
}

/** Tells the ends that were not told yet; returns their names. */
export function tellMemoryEnds(ends: readonly End[], db: Db = getDb()): string[] {
	if (ends.length === 0) return [];
	const stored = getSetting('memory_ends_told', db) ?? '';
	const told = wasTold(stored);
	const fresh = ends.filter((e) => !told(e));
	for (const e of fresh)
		notify(
			'memory.ended',
			{
				// the group of a piece of work is another each time
				key: e.unknown ? 'unknown' : e.work ? 'work' : e.name,
				severity: 'critical',
				title: titleOf(e),
				body: bodyOf(e)
			},
			{ db }
		);
	// the agent keeps the last few: what it no longer names is never asked about again
	const now = JSON.stringify(ends.map(markOf));
	if (now !== stored) setSetting('memory_ends_told', now, db);
	return fresh.map((e) => e.name);
}
