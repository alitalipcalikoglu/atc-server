// Whether another server runs a database, or may be running it by now: then nothing here starts it.
import * as m from '#lib/paraglide/messages.js';
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { containerNamed } from './containers.js';
import type { DatabaseRow } from './types.js';

type Place = Pick<DatabaseRow, 'movedTo' | 'guard' | 'containerName'>;

/** Why one that stands still stays so; null: whoever wants to may start it. */
export function stillBecause(row: Omit<Place, 'containerName'>): string | null {
	if (row.movedTo) return m.db_moved_desc({ server: row.movedTo });
	return row.guard ? m.db_guard_no_start() : null;
}

/** Why no work may be done on it that leaves it running; null: it may. */
export async function elsewhere(row: Place, a: AgentLike = agent): Promise<string | null> {
	const why = stillBecause(row);
	if (!why || row.movedTo) return why;
	// guarded and running, it has the word of another server
	return (await containerNamed(a, row.containerName))?.state === 'running' ? null : why;
}
