// What the panel does when the agent says that a change to SSH or the firewall nobody kept was put
// back (shared/undo.ts): the agent's timer did that without the panel, which may not even have been
// reachable. Said once to the administrators; and what the panel keeps in step with those settings
// (the ports the VPN closes) is set again, for the port SSH is on now and the rules that came back.
import { ackUndone } from '#lib/server/security.js';
import { invalidateFindings } from '#lib/server/security-view.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { log } from '#lib/server/log.js';
import { notify } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import { applyVpn } from '#lib/server/vpn/apply.js';
import { getVpn } from '#lib/server/vpn/store.js';
import type { Undone } from '#lib/shared/undo.js';

type Deps = {
	db?: Db;
	/** Sets what the VPN closes again; tests give their own. */
	reapply?: () => Promise<unknown>;
	ack?: (area: Undone['area']) => Promise<unknown>;
};

export async function tellUndone(list: readonly Undone[], deps: Deps = {}): Promise<void> {
	const db = deps.db ?? getDb();
	const ack = deps.ack ?? ((area) => ackUndone(area));
	for (const u of list) {
		notify(
			'security.undone',
			{
				key: u.area,
				severity: u.ok ? 'warning' : 'critical',
				title: say(u.ok ? `undone_${u.area}` : `undo_failed_${u.area}`),
				body: u.ok ? say('undone_body') : say('undo_failed_body', { error: u.error ?? '' }),
				data: { area: u.area, at: u.at }
			},
			{ db }
		);
		// until the agent knows it was said, the next minute would say it again
		await ack(u.area).catch((err: unknown) =>
			log.warn({ err, area: u.area }, 'the agent was not told that the undone change was announced')
		);
	}
	if (list.length === 0) return;
	invalidateFindings();
	if (deps.reapply ?? getVpn(db))
		await (deps.reapply ?? applyVpn)().catch((err: unknown) =>
			log.error({ err }, 'the VPN rules were not set again after a change was undone')
		);
}
