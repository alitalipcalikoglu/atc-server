// The agent ended an app or a container because the server had no memory left
// (agent/src/memory-watch.ts): told once each, at the look of the next minute.
import { formatBytes } from '#lib/format.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { notify } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import type { OpResult } from '#lib/shared/agent/ops.js';

type End = NonNullable<OpResult<'agent.ping'>['memoryEnds']>[number];

const bodyOf = (e: End) =>
	e.stopped
		? 'memory_ended_stopped'
		: e.stopFailed
			? 'memory_ended_not_stopped'
			: 'memory_ended_body';

/** Tells the ends that are newer than the last one told; returns their names. */
export function tellMemoryEnds(ends: readonly End[], db: Db = getDb()): string[] {
	const told = getSetting('memory_ends_told', db) ?? '';
	const fresh = ends.filter((e) => e.at > told);
	for (const e of fresh)
		notify(
			'memory.ended',
			{
				key: e.name,
				severity: 'critical',
				title: say('memory_ended', { name: e.name }),
				body: say(bodyOf(e), {
					free: formatBytes(e.freeBytes),
					used: formatBytes(e.bytes)
				})
			},
			{ db }
		);
	const last = fresh.at(-1);
	if (last) setSetting('memory_ends_told', last.at, db);
	return fresh.map((e) => e.name);
}
