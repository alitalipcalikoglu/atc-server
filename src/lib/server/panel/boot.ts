// The start of the panel: the database, the background work, and what an earlier panel left half done.
import { endInterruptedPersists } from '#lib/server/apps/release-writes.js';
import { endCutInstalls } from '#lib/server/apps/wordpress-unfinished.js';
import { sweepSiteLeftovers } from '#lib/server/sites/site-leftovers.js';
import { sweepDeployUploads } from '#lib/server/apps/deploy-jobs.js';
import { log } from '#lib/server/log.js';
import { sessionsFollowScheme } from '#lib/server/auth/sessions.js';
import { pruneRecords } from '#lib/server/panel/records.js';
import { ensureSetupToken } from '#lib/server/auth/setup.js';
import { isSetupDone } from '#lib/server/auth/users.js';
import { config } from '#lib/server/config.js';
import { getDb, migrateOnBoot } from '#lib/server/db/index.js';
import { turnOnIncrementalVacuum } from '#lib/server/db/care.js';
import { applyDateTimePrefs } from '#lib/server/platform/datetime-prefs.js';
import { startSampler } from '#lib/server/host/metrics.js';
import { startContainerSites } from '#lib/server/sites/container-sites.js';
import { applyCaddyOnBoot, applyVpnOnBoot, keepCaddyLoaded } from '#lib/server/caddy/load.js';
import { syncRegistries } from '#lib/server/docker/registry-accounts.js';
import { applyWalls } from '#lib/server/walls/limits.js';
import { applyVpnSaid } from '#lib/server/vpn/apply.js';
import { syncTasksOnBoot, tasksAfterDeploy } from '#lib/server/host/tasks.js';
import { checkSettings, getSetting, setSetting } from '#lib/server/settings.js';
import { watchLoopDelay } from '#lib/shared/node/self-usage.js';
import { startScheduler } from '#lib/server/platform/scheduler.js';
import { tellDowntime } from '#lib/server/notify/downtime.js';
import { dbLedger } from '#lib/server/platform/schedule-ledger.js';
import { startSelfSampler } from '#lib/server/panel/self.js';
import { closeInterruptedRuns } from '#lib/server/backup/backup-runs.js';
import { ensureDefaultRepoOnBoot } from '#lib/server/backup/backup-connect.js';
import { registerSchedules } from '#lib/server/backup/backup-schedule.js';
import { sweepBackupLeftovers } from '#lib/server/backup/backup-leftovers.js';
import { sweepRestoreFolders } from '#lib/server/backup/restore-folders.js';
import { startSchedules } from '#lib/server/panel/schedules.js';
import { startNotifications } from '#lib/server/notify/index.js';
import { startUpdateChecks } from '#lib/server/panel/updates.js';
import { noteCutImageDeploys } from '#lib/server/images/image-back.js';
import { endGates } from '#lib/server/sites/gate.js';
import { registerImages } from '#lib/server/images/image-deploy.js';
import { registerMissedPushes } from '#lib/server/apps/deploy-missed.js';
import { registerSkippedTasks } from '#lib/server/host/task-runs.js';
import { registerMaintenance } from '#lib/server/panel/maintenance.js';
import { writeLeftAudit } from '#lib/server/platform/audit.js';
import { flushGuests } from '#lib/server/platform/audit-guest.js';
import { setJobStore, untilDone } from '#lib/server/platform/jobs.js';
import { dbJobStore, interruptOnBoot } from '#lib/server/platform/job-store.js';
import { endInterruptedPause, endInterruptedStarts } from '#lib/server/backup/backup-pause.js';
import { endInterruptedRestoreOnBoot } from '#lib/server/backup/restore-journal.js';
import { tendSwaps } from '#lib/server/docker/container-swap.js';
import { sweepChallenges } from '#lib/server/dns/acme.js';
import { currentProvider } from '#lib/server/dns/accounts.js';
import { finishUpgrade } from '#lib/server/databases/database-upgrade.js';
import { answers, rebuildDatabase, syncDataVolumes } from '#lib/server/databases/containers.js';
import { onAloneDone } from '#lib/server/databases/holds.js';
import { forgetStarted } from '#lib/server/databases/started-for-dump.js';
import { getDatabase } from '#lib/server/databases/rows.js';
import { settlePendingDatabases } from '#lib/server/databases/changes.js';
import { registerRewinds } from '#lib/server/databases/rewind.js';
import { sweepTrials } from '#lib/server/databases/trial-load.js';
import { sweepRdbRestores } from '#lib/server/databases/load.js';
import { sweepRewinds } from '#lib/server/databases/rewind-restore.js';
import { deployHooks } from '#lib/server/apps/deploy-jobs.js';
import { purgeAfterDeploy } from '#lib/server/dns/purge.js';
import { settleCutSiteDeploys } from '#lib/server/sites/site-deploy.js';
import { recoverStoreUpdates } from '#lib/server/store/update.js';
import {
	deployEnded,
	deployLeftUnfinished,
	noteCutDeploys,
	tendRecoveries
} from '#lib/server/apps/deploy-recovery.js';
import { setAsidePorts } from '#lib/server/host/host-ports.js';
import { resumeStandbys } from '#lib/server/apps/standby.js';
import { tendStandbys } from '#lib/server/apps/standby-tend.js';
import { agentAnswers } from '#lib/server/agent/answers.js';
import { resumeQueueOnBoot } from '#lib/server/platform/job-queue.js';
// registers its queue handler: queued pushes start again after a restart
import '#lib/server/apps/deploy-hooks.js';

/** Work of the panel's start that needs the agent; a failed one is said and holds up no other. */
type Step = { run: () => unknown; failed: string; told?: (result: unknown) => void };
/** `done`: what is worth a line in the log (null: nothing), under `line`. */
function step<T>(
	run: () => T | Promise<T>,
	failed: string,
	line?: string,
	done?: (result: T) => object | null
): Step {
	return {
		run,
		failed,
		told: (result) => {
			const found = done?.(result as T);
			if (found && line) log.warn(found, line);
		}
	};
}
export async function runStep(s: Step, ready: Promise<void>): Promise<void> {
	try {
		await ready;
		const result = await s.run();
		s.told?.(result);
	} catch (err) {
		log.error({ err }, s.failed);
	}
}

// what its owner loaded or changed is in use from then on: no later backup may stop it
onAloneDone((id) => {
	const row = getDatabase(id);
	if (row) forgetStarted(row.containerName);
});

/** What a panel that ended in the middle of something left: each on its own, once the agent answers. */
export const LEFTOVERS: readonly Step[] = [
	// it gave up after its own four tries when the agent came later than that: on a restored server no
	// task had its timer until somebody saved one
	step(syncTasksOnBoot, 'scheduled tasks not written at start'),
	step(() => writeLeftAudit(), 'audit lines of the last run not written'),
	step(endInterruptedPause, 'backup: stopped apps not started again'),
	step(endInterruptedStarts, 'backup: databases started for their dump not stopped'),
	step(sweepRestoreFolders, 'opened backups not looked at', 'opened backups put in order', (r) =>
		r.removed.length + r.adopted.length > 0 ? r : null
	),
	step(
		endInterruptedPersists,
		'apps stopped for a kept path not started again',
		'apps stopped for a kept path started again',
		(apps) => (apps.length > 0 ? { apps } : null)
	),
	// a WordPress whose administrator was not made yet: whoever came first would have become it
	step(endCutInstalls, 'apps: cut installations not removed', 'apps: cut installations', (apps) =>
		apps.length > 0 ? { apps } : null
	),
	// an update of a store app the panel's end cut: back to the version from before it
	step(
		() => recoverStoreUpdates(),
		'store: cut updates not put back',
		'store: cut updates are put back',
		(jobs) => (jobs.length > 0 ? { apps: jobs.length } : null)
	),
	step(
		() => settleCutSiteDeploys(),
		'deploy: cut site deploys not looked at',
		'deploy: cut site deploys had been made live',
		(sites) => (sites.length > 0 ? { sites } : null)
	),
	// files of sites whose delete was cut: no delete of before this start is still going
	step(sweepSiteLeftovers, 'files of deleted sites not looked at', 'files of deleted sites', (r) =>
		r.removed.length + r.failed.length > 0 ? r : null
	),
	// archives uploaded for a deploy that never began: no job of before this start is left
	step(
		sweepDeployUploads,
		'deploy archives not swept',
		'deploy archives nothing waits for removed',
		(files) => (files > 0 ? { files } : null)
	),
	// half dumps and whole copies of SQLite files of a backup the panel ended in
	step(
		sweepBackupLeftovers,
		'backup: leftovers of a cut run not removed',
		'backup: dumps and leftovers of a cut run put in order',
		(r) => (r.removed.length + r.adopted.length > 0 ? r : null)
	),
	// a database of before 1.33.1 may have its data in another volume than its record names
	step(
		syncDataVolumes,
		'databases: the volumes could not be read',
		'databases: records now name their volume',
		(databases) => (databases > 0 ? { databases } : null)
	),
	// the copy a restore of a key/value store was loading when the panel ended
	step(
		sweepRdbRestores,
		'databases: copies of a cut restore not removed',
		'databases: copies of a cut restore removed',
		(copies) => (copies > 0 ? { copies } : null)
	),
	// a new database that was being filled with an older state
	step(
		sweepRewinds,
		'databases: new ones of a cut way back not removed',
		'databases: new ones of a cut way back removed',
		(databases) => (databases > 0 ? { databases } : null)
	),
	// the server a rehearsal was loading a dump into when the panel ended
	step(
		sweepTrials,
		'databases: servers of a cut rehearsal not removed',
		'databases: servers of a cut rehearsal removed',
		(servers) => (servers > 0 ? { servers } : null)
	),
	step(
		swapsAndDatabases,
		'databases: cut changes not settled',
		'databases: cut changes settled',
		(n) => (n > 0 ? { databases: n } : null)
	)
];

async function swapsAndDatabases(): Promise<number> {
	await tendSwaps({
		finishUpgrade,
		answers: (name) => answers({ containerName: name }),
		// the record still names the old volume and image: the version change never finished
		rebuild: async (u) => {
			const row = getDatabase(u.database);
			if (!row) throw new Error(`database ${u.database} has no record`);
			await untilDone(() => rebuildDatabase(row));
		}
	});
	// once the containers are the ones that stay: a change of names or of the password that the
	// panel's end cut gets the record the database itself takes
	return settlePendingDatabases();
}

/** A server that is set up: what it should run is given to it again, and what was cut is ended. */
function takeUp(agentUp: Promise<void>): void {
	endGates();
	void keepCaddyLoaded();
	void applyVpnOnBoot(async () => {
		const problem = await applyVpnSaid();
		if (problem) log.warn({ problem }, 'vpn: applied at the start, and not all of it stands');
	});
	void applyVpnOnBoot(() => applyWalls());
	void endInterruptedRestoreOnBoot().catch((err: unknown) =>
		log.error({ err }, 'restore: a restore cut short was not taken back')
	);
	// after a restore or a move the agent's copy of the logins is another server's or missing
	void applyCaddyOnBoot(() => syncRegistries(), undefined, 'image registry accounts');
	for (const s of LEFTOVERS) void runStep(s, agentUp);
	// a setting this release cannot read is named once, here, and on the home page
	try {
		checkSettings();
	} catch (err) {
		log.warn({ err }, 'settings: the stored settings could not be checked');
	}
	void tendStandbys();
	void tendRecoveries().catch((err: unknown) =>
		log.error({ err }, 'deploy: interrupted deploys not recovered')
	);
	// no order runs yet: every validation record still written down outlived its order
	void Promise.resolve()
		.then(() => sweepChallenges(currentProvider()))
		.then(
			(n) => n > 0 && log.warn({ records: n }, 'dns: validation records of cut orders removed'),
			(err: unknown) => log.warn({ err }, 'dns: validation records of cut orders not removed')
		);
}

/**
 * A trial start of a new release before it goes live (install.sh): its migrations run on a copy of
 * the database and it answers /api/health; nothing that reaches outside starts (no scheduler, no
 * Caddy or VPN apply, no samplers or notifications), the live panel keeps doing all of that.
 */
export function trialStart(): void {
	migrateOnBoot();
	log.info('trial start: migrations done, background work left to the live panel');
}

/** Everything that begins with the panel, in the order it has to. */
export function startPanel(): void {
	migrateOnBoot();
	// once per install: before any request is served, so the rewrite holds nobody up
	const vacuumMs = turnOnIncrementalVacuum(getDb());
	if (vacuumMs !== null) log.info({ ms: vacuumMs }, 'database incremental vacuum turned on');
	applyDateTimePrefs();
	void pruneRecords('loginAttempts').catch(() => undefined);
	ensureSetupToken();
	watchLoopDelay();
	startSelfSampler();
	startSampler();
	closeInterruptedRuns();
	noteCutDeploys();
	noteCutImageDeploys();
	registerImages();
	const kept = resumeStandbys();
	if (kept) log.warn({ apps: kept }, 'deploy: visitors stay with the stand-ins of these apps');
	deployHooks.settled.push((target, id) => {
		if (target === 'app') void tasksAfterDeploy(id);
	});
	deployHooks.finished.push((target, _name, outcome, id) => {
		if (outcome.status === 'ok') void purgeAfterDeploy(target, id);
		if (target !== 'app') return;
		deployEnded(id, outcome);
		deployLeftUnfinished(id, outcome);
		if (setAsidePorts().length) void tendStandbys();
	});
	const ended = sessionsFollowScheme(config.SESSION_SECURE);
	if (ended) log.info({ ended }, 'the panel moved to HTTPS: sessions of plain http ended');
	interruptOnBoot();
	setJobStore(dbJobStore());
	const agentUp = agentAnswers();
	void runStep(step(resumeQueueOnBoot, 'the queued work was not started again'), agentUp);
	registerSchedules();
	void ensureDefaultRepoOnBoot();
	startSchedules();
	startNotifications();
	startUpdateChecks();
	registerMaintenance();
	registerRewinds();
	registerMissedPushes();
	registerSkippedTasks();
	// what was only counted for requests without a session is written before the panel stops
	process.once('SIGTERM', () => {
		try {
			flushGuests(Date.now(), getDb(), true);
		} catch (err) {
			log.warn({ err }, 'the counts of refused sign-ins were not written');
		}
	});
	const tick = getSetting('scheduler_tick');
	tellDowntime(tick ? new Date(tick) : null);
	startScheduler(
		{
			load: () => {
				const at = getSetting('scheduler_tick');
				return at ? new Date(at) : null;
			},
			save: (at) => setSetting('scheduler_tick', at.toISOString())
		},
		dbLedger()
	);
	if (process.env.NODE_ENV !== 'production') return;
	if (isSetupDone()) takeUp(agentUp);
	// not only after the setup: the first container site may come before the panel starts again
	startContainerSites();
}
