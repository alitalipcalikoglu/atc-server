// What the panel does by the clock: every timed look and how often it is taken.
import { getRepo } from '#lib/server/backup/backup-repos.js';
import { diskMount } from '#lib/remote-disks.js';
import { agent } from '#lib/server/agent/client.js';
import { sampleApps } from '#lib/server/apps/app-usage.js';
import { listApps } from '#lib/server/apps/apps.js';
import { deployHooks } from '#lib/server/apps/deploy-jobs.js';
import { backupHooks } from '#lib/server/backup/backup-plan.js';
import { scheduledRepos } from '#lib/server/backup/backup-schedule.js';
import { applyCaddy, caddyLater, lookForProxies } from '#lib/server/caddy/load.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { dnsSettings } from '#lib/server/dns/provider.js';
import { ensureWildcards, isWildcard } from '#lib/server/dns/wildcard.js';
import { sampleContainers } from '#lib/server/docker/container-usage.js';
import { fake } from '#lib/server/fake.js';
import { quotaUsage } from '#lib/server/host/disk-quota.js';
import { agentReady, loadDisks, subscribeStats } from '#lib/server/host/monitor.js';
import { listRemoteDisks, remoteDisks, watchedRemoteDisks } from '#lib/server/host/remote-disks.js';
import { listServices, updateHooks, updatesSummary } from '#lib/server/host/system.js';
import { collectRuns, pruneRuns } from '#lib/server/host/task-runs.js';
import { rollup } from '#lib/server/host/usage.js';
import { log } from '#lib/server/log.js';
import { mailTurn } from '#lib/server/mail/watch.js';
import { getRules, repeatOpen, tellDamagedFilters } from '#lib/server/notify/events.js';
import {
	evaluateAgent,
	evaluateAppDisks,
	evaluateBackups,
	evaluateCerts,
	evaluateClock,
	evaluateDisks,
	evaluateLogins,
	evaluateMissingCerts,
	evaluatePatches,
	evaluateReboot,
	evaluateRemoteDisks,
	evaluateServices,
	evaluateSitePasswords,
	evaluateStats,
	evaluateUpdates,
	evaluateUploads,
	onBackupFinished,
	onDeployFinished
} from '#lib/server/notify/rules.js';
import { sendAudit, watchAudit } from '#lib/server/platform/audit-export.js';
import { retryQueued } from '#lib/server/platform/job-queue.js';
import { schedule } from '#lib/server/platform/scheduler.js';
import { readOr, runSteps } from '#lib/server/platform/steps.js';
import { repairGuards } from '#lib/server/vpn/apply.js';
import { refreshFindings } from '#lib/server/security/security-view.js';
import { listCertRows } from '#lib/server/sites/certs.js';
import { siteTries } from '#lib/server/sites/site-password.js';
import { refreshCloudflareRanges } from '#lib/server/sites/trusted-proxies.js';
import { dropEndedCerts } from '#lib/server/sites/uploaded-certs.js';
import { checkStoreUpdates } from '#lib/server/store/image-check.js';
import { watchServers } from '#lib/server/servers/servers.js';
import { runDueChecks } from '#lib/server/uptime/queue.js';
import { sampleVpn } from '#lib/server/vpn/traffic.js';
import { beat } from '#lib/server/notify/heartbeat.js';

/** Small tasks of every minute: their records are written together. */
const LIGHT = { light: true } as const;
let started = false;

/**
 * The disk limits of the apps against what their accounts use. Without the agent nothing is known:
 * open alerts stay as they are. They used to be closed as "the app has no limit any more" at every
 * restart of the agent and opened again a few minutes later.
 */
export async function appDisksTurn(
	deps: {
		ready?: () => boolean;
		apps?: () => { id: string; name: string; user: string; diskLimitMb: number | null }[];
		usage?: typeof quotaUsage;
		db?: Db;
	} = {}
): Promise<void> {
	if (!(deps.ready ?? agentReady)()) return;
	const limited = (deps.apps ?? listApps)().filter((a) => a.diskLimitMb);
	// no app has a limit: what is open belongs to a limit that was taken away
	if (!limited.length)
		return evaluateAppDisks([], getRules(deps.db), deps.db ? { db: deps.db } : {});
	const users = await (deps.usage ?? (() => quotaUsage({}, { settled: false })))().catch(
		() => null
	);
	// quota cannot be read (switched off, agent busy): keep what is open
	if (!users) return;
	evaluateAppDisks(
		limited.flatMap((a) => {
			const u = users[a.user];
			return u
				? [{ id: a.id, name: a.name, usedBytes: u.usedKb * 1024, limitBytes: u.limitKb * 1024 }]
				: [];
		}),
		getRules(deps.db),
		deps.db ? { db: deps.db } : {}
	);
}

export function startSchedules(): void {
	if (started) return;
	started = true;
	// app and container CPU and memory history; in the E2E fakes too, so the pages have a chart.
	// One failing source (Docker down, pm2 not answering) does not stop the other or the rollup.
	schedule(
		'apps.usage',
		'* * * * *',
		async () => {
			// one failing source (Docker down, pm2 not answering) does not stop the other or the
			// rollup; the task still fails, so that a source that stays broken is told
			try {
				await runSteps({ apps: sampleApps, containers: sampleContainers }, { together: true });
			} finally {
				rollup();
			}
		},
		LIGHT
	);
	// Under the E2E fakes the clock decides nothing: the fake disk is 93% full, so the five-minute
	// check would open an alert in the middle of whichever test happens to run then.
	watchAudit();
	schedule('audit.export', '* * * * *', () => sendAudit(), LIGHT);
	if (!fake()) startTimedRules();
	deployHooks.finished.push((target, name, outcome) => onDeployFinished(target, name, outcome));
	// an installed update marks its warning resolved at once, not at the next hourly check
	updateHooks.finished.push(async () =>
		evaluateUpdates(await updatesSummary().catch(() => null), getRules())
	);
	backupHooks.finished.push((run) =>
		onBackupFinished({ ...run, repo: run.repoId ? getRepo(run.repoId)?.name : undefined })
	);
}

function startTimedRules(): void {
	// sites and apps answer on their own schedule (1/5/15 minutes); the task picks the due checks
	schedule('rules.uptime', '* * * * *', () => runDueChecks(), LIGHT);
	// the panels of the other servers this one watches
	schedule('rules.servers', '* * * * *', () => watchServers(), LIGHT);
	// finished runs of the scheduled tasks, with their output and a word when one failed
	schedule('tasks.collect', '* * * * *', () => collectRuns(), LIGHT);
	// wildcard certificates: renewed 30 days before their end, a failed one tried again
	schedule('dns.certs', '23 */6 * * *', async () => {
		ensureWildcards(() => applyCaddy());
		await dropEndedCerts(() => applyCaddy(), 6);
	});
	schedule('caddy.cloudflare', '41 4 * * 1', async () => {
		if (await refreshCloudflareRanges())
			await applyCaddy().catch((err: unknown) => caddyLater(err));
	});
	// a name moved behind Cloudflare, or away from it, at its DNS: nothing here was changed
	schedule('caddy.cloudflare-names', '11,41 * * * *', () => lookForProxies(), LIGHT);
	// WireGuard forgets handshakes and traffic on a reboot; the totals are kept with the devices
	schedule('vpn.traffic', '*/5 * * * *', () => sampleVpn(), LIGHT);
	schedule('queue.retry', '* * * * *', () => Promise.resolve(retryQueued()), LIGHT);
	schedule('tasks.prune', '17 3 * * *', () => pruneRuns());
	schedule('store.updates', '41 4 * * *', () => checkStoreUpdates());
	subscribeStats(
		(s) => {
			try {
				evaluateStats(s, getRules());
			} catch (e) {
				log.error({ err: e }, 'stats rule failed');
			}
		},
		{ page: false }
	);
	schedule(
		'rules.agent',
		'* * * * *',
		() => {
			evaluateAgent(agentReady());
			return Promise.resolve();
		},
		LIGHT
	);
	schedule('notify.heartbeat', '* * * * *', () => beat(), LIGHT);
	schedule(
		'notify.repeat',
		'*/5 * * * *',
		() => {
			tellDamagedFilters();
			return Promise.resolve(repeatOpen());
		},
		LIGHT
	);
	schedule('rules.mail', '4-59/10 * * * *', () => mailTurn(), LIGHT);
	schedule('rules.app-disks', '*/5 * * * *', () => appDisksTurn(), LIGHT);
	schedule(
		'rules.remote-disks',
		'* * * * *',
		async () => {
			if (agentReady()) evaluateRemoteDisks(await watchedRemoteDisks());
		},
		LIGHT
	);
	// on its own, slower turn: counting what waits searches the cache of every disk
	schedule(
		'rules.uploads',
		'*/10 * * * *',
		async () => {
			if (agentReady() && remoteDisks().length > 0)
				evaluateUploads((await listRemoteDisks()).filter((d) => d.state !== 'unknown'));
		},
		LIGHT
	);
	schedule(
		'rules.disks-services',
		'*/5 * * * *',
		() => {
			const rules = getRules();
			// without the agent nothing of the server can be read: that is told by its own alert,
			// not by every task that asks it
			const up = agentReady();
			return runSteps({
				disks: async () => {
					const disks = await loadDisks();
					if (!up && !disks) return;
					const remote = up ? await watchedRemoteDisks() : [];
					const sized = remote.flatMap(({ mount, usedBytes, totalBytes, availableBytes }) =>
						usedBytes !== null && totalBytes !== null && availableBytes !== null
							? [{ mount, usedBytes, totalBytes, availableBytes }]
							: []
					);
					// a remote disk that is defined and cannot be measured now keeps its alert
					const unmeasured = [
						...remoteDisks().map((d) => diskMount(d.name)),
						...remote.map((d) => d.mount)
					].filter((mount) => !sized.some((s) => s.mount === mount));
					evaluateDisks([...readOr(disks, 'the disks'), ...sized], rules, { unmeasured });
				},
				services: async () => {
					if (up) evaluateServices(await listServices({ enabled: false }));
				},
				logins: () => evaluateLogins(getDb(), rules, new Date()),
				sitePasswords: () => evaluateSitePasswords(siteTries(), rules)
			});
		},
		LIGHT
	);
	// on its own, slower turn: it starts five to eight programs (ufw, sshd, fail2ban per jail), and
	// ran every five minutes past its cache on a server where nothing had changed. What
	// the panel itself changes drops the cache at once; this finds what was changed by hand.
	schedule('rules.security', '7,37 * * * *', async () => {
		if (!agentReady()) return;
		await runSteps({ vpn: () => repairGuards(), findings: () => refreshFindings() });
	});
	schedule('rules.certs-updates', '15 * * * *', () => {
		const rules = getRules();
		const up = agentReady();
		return runSteps({
			certs: async () => {
				if (!up) return;
				// only certificates that serve a domain: one of a removed site may expire in peace
				const certs = readOr(await listCertRows(), 'the certificates');
				evaluateCerts(
					certs.flatMap((c) =>
						c.used && c.notAfter ? [{ domain: c.domain, notAfter: c.notAfter }] : []
					),
					rules
				);
				// the wildcard ones the panel gets itself tell their own failed tries (cert.failed); without
				// a DNS provider nobody tries
				const tried = dnsSettings() !== null;
				evaluateMissingCerts(certs.filter((c) => !tried || !isWildcard(c.domain)));
			},
			updates: async () => {
				if (!up) return;
				const updates = readOr(await updatesSummary(), 'the waiting updates');
				evaluateUpdates(updates, rules);
				evaluateReboot(updates.rebootRequired, rules);
			},
			backups: () => {
				const plan = scheduledRepos();
				evaluateBackups(plan.repos, plan.staleHours);
			},
			clock: async () => {
				if (!up) return;
				const settings = await agent.call('system.settings', {}, { timeoutMs: 30_000 });
				evaluateClock(settings);
				if (!settings.autoUpdates.installed) return;
				const { runs } = await agent.call('system.patchRuns', {}, { timeoutMs: 30_000 });
				evaluatePatches({ enabled: settings.autoUpdates.enabled, runs });
			}
		});
	});
}
