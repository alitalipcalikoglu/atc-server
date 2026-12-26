// The end of the panel's own update, told once. An update that failed, or was rolled back by the
// installer or by the recovery at the next start, left the panel on its old release and said so
// only on the page that had started it: whoever started it and closed the tab, or an update that
// fell with a restart of the server, was never told (audit 2026-12-23).
import { getDb, type Db } from '#lib/server/db/index.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import { updateStatus } from '#lib/server/panel/updates.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { notify } from './events.js';
import { say } from './text.js';

/** An update nothing is known of after this long is not waited for any more. */
const GIVE_UP_MS = 24 * 3600_000;

type Deps = { db?: Db; agent?: AgentLike; now?: Date };

/**
 * Looks at the last update once it has ended. Returns true when there is nothing more to ask
 * (told, ended well, or given up), so that the caller stops asking.
 */
export async function tellLastUpdate(deps: Deps = {}): Promise<boolean> {
	const db = deps.db ?? getDb();
	const last = getSetting('update_state', db);
	if (!last || last.told) return true;
	const now = deps.now ?? new Date();
	const done = (): true => {
		setSetting('update_state', { ...last, told: true }, db);
		return true;
	};
	const st = await updateStatus(last.id, { agent: deps.agent }).catch(() => null);
	if (!st || st.status === 'running' || st.status === 'unknown')
		// its record is gone with a restart of the server and no recovery wrote one: nothing to tell
		return now.getTime() - Date.parse(last.startedAt) > GIVE_UP_MS ? done() : false;
	if (st.status === 'done') return done();
	notify(
		'panel.update',
		{
			key: last.id,
			severity: st.status === 'failed' ? 'critical' : 'warning',
			title: say(st.status === 'failed' ? 'panel_update_failed' : 'panel_update_rolled_back', {
				version: last.version
			}),
			body: say('panel_update_body', { phase: st.phase, error: st.error ?? '' }),
			data: { id: last.id, version: last.version, status: st.status }
		},
		{ db, now: () => now }
	);
	return done();
}
