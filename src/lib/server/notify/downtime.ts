// The panel was off: told on the next start, because nothing was watched or sent in the meantime.
import { uptime } from 'node:os';
import type { Db } from '#lib/server/db/index.js';
import { notify } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';

/** Shorter is an update or a restart of the panel. */
export const DOWNTIME_MINUTES = 5;

/** `lastTick` is the scheduler's last minute before the stop. Returns whether it was told. */
export function tellDowntime(
	lastTick: Date | null,
	deps: { db?: Db; now?: () => Date; serverUptimeSec?: number } = {}
): boolean {
	const now = (deps.now ?? (() => new Date()))();
	const minutes = lastTick ? Math.round((now.getTime() - lastTick.getTime()) / 60_000) : 0;
	if (!lastTick || minutes < DOWNTIME_MINUTES) return false;
	const rebooted = (deps.serverUptimeSec ?? uptime()) < minutes * 60;
	notify(
		'panel.down',
		{
			severity: 'warning',
			title: say(rebooted ? 'server_was_off' : 'panel_was_off', { minutes }),
			body: say('was_off_body'),
			data: { from: lastTick.toISOString(), to: now.toISOString(), rebooted }
		},
		deps
	);
	return true;
}
