// The agent ended an app or a container because the server had no memory left
// (agent/src/memory-watch.ts), or the kernel a process of an app at its own limit: told once each, at the look of the next minute.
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

/** Tells the ends that are newer than the last one told; returns their names. */
export function tellMemoryEnds(ends: readonly End[], db: Db = getDb()): string[] {
	const told = getSetting('memory_ends_told', db) ?? '';
	const fresh = ends.filter((e) => e.at > told);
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
	const last = fresh.at(-1);
	if (last) setSetting('memory_ends_told', last.at, db);
	return fresh.map((e) => e.name);
}
