// What the panel looks at once an hour: certificates, waiting updates, backups that are late, the
// clock. Nothing of it is urgent when it goes wrong; but once somebody has put it right, its alert
// stood open until the next full look: a server that had been restarted still asked for a restart.
// So whatever has an open alert is looked at again in between.
import { agent } from '#lib/server/agent/client.js';
import { scheduledRepos } from '#lib/server/backup/backup-schedule.js';
import { getDb } from '#lib/server/db/index.js';
import { dnsSettings } from '#lib/server/dns/provider.js';
import { isWildcard } from '#lib/server/dns/wildcard.js';
import { agentReady } from '#lib/server/host/monitor.js';
import { invalidateUpdatesCache, updatesSummary } from '#lib/server/host/system.js';
import { getRules, openKeys } from '#lib/server/notify/events.js';
import {
	evaluateBackups,
	evaluateCerts,
	evaluateClock,
	evaluateMissingCerts,
	evaluatePatches,
	evaluateReboot,
	evaluateUpdates
} from '#lib/server/notify/rules.js';
import { readOr, runSteps } from '#lib/server/platform/steps.js';
import { listCertRows } from '#lib/server/sites/certs.js';
import type { EventKind } from '#lib/shared/notify.js';

export const slowLooks = {
	certs: async (): Promise<void> => {
		if (!agentReady()) return;
		// only certificates that serve a domain: one of a removed site may expire in peace
		const certs = readOr(await listCertRows(), 'the certificates');
		evaluateCerts(
			certs.flatMap((c) =>
				c.used && c.notAfter ? [{ domain: c.domain, notAfter: c.notAfter }] : []
			),
			getRules()
		);
		// a wildcard is ordered by the panel, which tells its own failures; without the key of
		// a DNS provider nobody tries
		const tried = dnsSettings() !== null;
		evaluateMissingCerts(certs.filter((c) => !tried || !isWildcard(c.domain)));
	},
	updates: async (): Promise<void> => {
		if (!agentReady()) return;
		// what was installed by hand is in no cache of the panel
		invalidateUpdatesCache();
		const updates = readOr(await updatesSummary(), 'the waiting updates');
		evaluateUpdates(updates, getRules());
		evaluateReboot(updates.rebootRequired, getRules());
	},
	backups: (): void => {
		const plan = scheduledRepos();
		evaluateBackups(plan.repos, plan.staleHours);
	},
	clock: async (): Promise<void> => {
		if (!agentReady()) return;
		const settings = await agent.call('system.settings', {}, { timeoutMs: 30_000 });
		evaluateClock(settings);
		if (!settings.autoUpdates.installed) return;
		const { runs } = await agent.call('system.patchRuns', {}, { timeoutMs: 30_000 });
		evaluatePatches({ enabled: settings.autoUpdates.enabled, runs });
	}
};
type Look = keyof typeof slowLooks;

/** The alerts each look opens and closes. */
const KINDS: Record<Look, readonly EventKind[]> = {
	certs: ['cert.late', 'cert.missing'],
	updates: ['security.updates', 'reboot.required'],
	backups: ['backup.missed'],
	clock: ['clock.unsynced', 'patch.failed']
};
/** Between two looks at what is open: the answers cost programs on the server. */
export const OPEN_LOOK_MS = 10 * 60_000;
const looked = new Map<Look, number>();

/**
 * Every minute: the looks with an open alert, each once right after the panel's start (after a
 * restart of the server it may be over) and then every ten minutes until it is closed.
 */
export async function openLooks(
	now = Date.now(),
	looks: Record<Look, () => unknown> = slowLooks,
	ready: () => boolean = agentReady
): Promise<void> {
	if (!ready()) return;
	const db = getDb();
	const due = (Object.keys(KINDS) as Look[]).filter(
		(look) =>
			now - (looked.get(look) ?? -Infinity) >= OPEN_LOOK_MS &&
			KINDS[look].some((kind) => openKeys(kind, db).size > 0)
	);
	for (const look of due) looked.set(look, now);
	await runSteps(Object.fromEntries(due.map((look) => [look, looks[look]])));
}

/** Tests: as after a start of the panel. */
export const forgetOpenLooks = (): void => looked.clear();
