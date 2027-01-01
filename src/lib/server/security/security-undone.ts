// What the panel does when the agent says that a change to SSH or the firewall nobody kept was put
// back (shared/undo.ts): the agent's timer did that without the panel, which may not even have been
// reachable. Said once to the administrators; and what the panel keeps in step with those settings
// (the ports the VPN closes) is set again, for the port SSH is on now and the rules that came back.
// That it has to be is written down before the agent forgets the undone change, and stays until the
// rules are known to stand: a try that failed was only a line in the log.
import { ackUndone } from '#lib/server/security/security.js';
import { invalidateFindings } from '#lib/server/security/security-view.js';
import { onDisk } from '#lib/server/db/durable.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { log } from '#lib/server/log.js';
import { errMessage } from '#lib/shared/error-message.js';
import { fire, notify, resolve } from '#lib/server/notify/events.js';
import { deleteSetting, getSetting, setSetting } from '#lib/server/settings.js';
import { say } from '#lib/server/notify/text.js';
import { applyVpnChecked } from '#lib/server/vpn/apply.js';
import { getVpn } from '#lib/server/vpn/store.js';
import type { Undone } from '#lib/shared/undo.js';

type Deps = {
	db?: Db;
	now?: Date;
	ack?: (area: Undone['area']) => Promise<unknown>;
};

export async function tellUndone(list: readonly Undone[], deps: Deps = {}): Promise<void> {
	const db = deps.db ?? getDb();
	if (list.length === 0) return;
	const now = deps.now ?? new Date();
	if (getVpn(db))
		setSetting(
			'vpn_reapply',
			{ since: now.toISOString(), tries: 0, nextAt: now.toISOString() },
			db
		);
	const ack = deps.ack ?? ((area) => ackUndone(area));
	for (const u of list) {
		notify(
			'security.undone',
			{
				key: u.area,
				severity: u.ok ? 'warning' : 'critical',
				title: say(u.ok ? `undone_${u.area}` : `undo_failed_${u.area}`),
				body: !u.ok
					? say('undo_failed_body', { error: u.error ?? '' })
					: u.gone?.length
						? say('undone_body_gone', { rules: u.gone.join(', ') })
						: say('undone_body'),
				data: { area: u.area, at: u.at }
			},
			{ db }
		);
		// Until the agent knows it was said, the next minute would say it again. It forgets the change
		// then, so what is owed has to survive a power cut first
		await onDisk(db)
			.then(() => ack(u.area))
			.catch((err: unknown) =>
				log.warn(
					{ err, area: u.area },
					'the agent was not told that the undone change was announced'
				)
			);
	}
	invalidateFindings();
	await reapplyVpn({ db, now });
}

const REAPPLY_MAX_MS = 10 * 60_000;
let applying = false;
/**
 * Sets the VPN's rules again when that is still owed: at once, then after 1, 2, 4… minutes, at most
 * ten. An alert stands from the first failure until they are in place. Asked every minute.
 */
export async function reapplyVpn({
	db = getDb(),
	now = new Date()
}: { db?: Db; now?: Date } = {}): Promise<void> {
	const owed = getSetting('vpn_reapply', db);
	if (!owed || applying || Date.parse(owed.nextAt) > now.getTime()) return;
	applying = true;
	let error: string | null = null;
	try {
		// removed meanwhile: there are no rules to set
		if (getVpn(db)) await applyVpnChecked(db);
	} catch (err) {
		log.error({ err }, 'the VPN rules were not set again after a change was undone');
		error = errMessage(err);
	} finally {
		applying = false;
	}
	// another change was undone while this ran: that one is still owed
	const still = getSetting('vpn_reapply', db);
	if (still?.since !== owed.since) return;
	if (error === null) {
		deleteSetting('vpn_reapply', db);
		resolve('security.undone', 'vpn', { title: say('vpn_reapplied') }, { db, now: () => now });
		return;
	}
	const wait = Math.min(60_000 * 2 ** Math.min(owed.tries, 10), REAPPLY_MAX_MS);
	setSetting(
		'vpn_reapply',
		{ ...owed, tries: owed.tries + 1, nextAt: new Date(now.getTime() + wait).toISOString() },
		db
	);
	fire(
		'security.undone',
		'vpn',
		{
			severity: 'critical',
			title: say('vpn_not_reapplied'),
			body: say('vpn_not_reapplied_body', { error })
		},
		{ db, now: () => now }
	);
}
