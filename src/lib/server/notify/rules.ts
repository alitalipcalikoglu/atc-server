// Rule evaluators: pure `evaluate*` functions turn facts into fire/resolve calls, and `startRules()`
// wires them to the sampler (cpu/memory/agent), the minute scheduler (disks, services, certs,
// logins, updates) and the deploy/backup hooks. Thresholds live in the `notify_rules` setting.
import { mailTurn } from '#lib/server/mail/watch.js';
import { fake } from '#lib/server/fake.js';
import { applyCaddy, caddyLater, lookForProxies } from '#lib/server/sites/sites.js';
import { siteTries, type SiteTries } from '#lib/server/sites/site-password.js';
import { dnsSettings } from '#lib/server/dns/provider.js';
import { ensureWildcards, isWildcard } from '#lib/server/dns/wildcard.js';
import { dropEndedCerts } from '#lib/server/sites/uploaded-certs.js';
import { refreshCloudflareRanges } from '#lib/server/sites/trusted-proxies.js';
import { retryQueued } from '#lib/server/platform/job-queue.js';
import { and, eq, gte } from 'drizzle-orm';
import { getDb, type Db } from '#lib/server/db/index.js';
import { loginAttempt } from '#lib/server/db/schema.js';
import { agentReady, loadDisks, subscribeStats } from '#lib/server/host/monitor.js';
import { listServices, updatesSummary, updateHooks } from '#lib/server/host/system.js';
import { listCertRows } from '#lib/server/sites/certs.js';
import { listRemoteDisks, remoteDisks, watchedRemoteDisks } from '#lib/server/host/remote-disks.js';
import { quotaUsage } from '#lib/server/host/disk-quota.js';
import { diskMount } from '#lib/remote-disks.js';
import { HYSTERESIS_POINTS } from '#lib/notifications.js';
import { listApps } from '#lib/server/apps/apps.js';
import { backupHooks, scheduledRepos } from '#lib/server/backup/backups.js';
import { getRepo } from '#lib/server/backup/backup-repos.js';
import type { RunError } from '#lib/backups.js';
import { refreshFindings } from '#lib/server/security/security-view.js';
import { deployHooks } from '#lib/server/apps/deploy-jobs.js';
import { schedule } from '#lib/server/platform/scheduler.js';
import { checkStoreUpdates } from '#lib/server/store/store.js';
import { runDueChecks } from '#lib/server/uptime/uptime.js';
import { sampleApps } from '#lib/server/apps/app-usage.js';
import { sampleContainers } from '#lib/server/docker/container-usage.js';
import { rollup } from '#lib/server/host/usage.js';
import { sampleVpn } from '#lib/server/vpn/traffic.js';
import { collectRuns, pruneRuns } from '#lib/server/host/tasks.js';
import {
	fire,
	getRules,
	repeatOpen,
	resolve,
	resolveMissing,
	tellDamagedFilters,
	notify,
	type NotifyRules
} from '#lib/server/notify/events.js';
import { log } from '#lib/server/log.js';
import { agent } from '#lib/server/agent/client.js';
import { readOr, runSteps } from '#lib/server/platform/steps.js';
import type { Stats } from '#lib/shared/stats.js';
import { say } from './text.js';
import { beat } from './heartbeat.js';
import type { DeployOutcome } from '#lib/server/apps/deploy-context.js';

type Deps = { db?: Db; now?: () => Date };
const pct = (used: number, total: number) => (total > 0 ? Math.round((used / total) * 100) : 0);

// ---- disks -------------------------------------------------------------------------------------
export function evaluateDisks(
	disks: {
		mount: string;
		usedBytes: number;
		totalBytes: number;
		availableBytes: number;
		inodesTotal?: number;
		inodesFree?: number;
	}[],
	rules: NotifyRules,
	deps: Deps & {
		/**
		 * Disks that are defined but could not be measured at this look (a remote disk whose
		 * connection is gone): nothing is known of them, so their alerts stay as they are. They
		 * were closed as "the disk was removed" (audit 2026-12-23).
		 */
		unmeasured?: readonly string[];
	} = {}
): void {
	const live: string[] = [...(deps.unmeasured ?? [])];
	for (const d of disks) {
		if (d.totalBytes < 1_000_000_000 && d.mount !== '/') continue; // tmpfs & friends
		live.push(d.mount);
		const bytes = pct(d.usedBytes, d.totalBytes);
		// file entries (inodes) run out with gigabytes to spare: whichever is fuller counts
		const entries =
			d.inodesTotal && d.inodesFree !== undefined
				? pct(d.inodesTotal - d.inodesFree, d.inodesTotal)
				: 0;
		const byEntries = entries > bytes;
		const p = Math.max(bytes, entries);
		const data = {
			mount: d.mount,
			percent: p,
			availableBytes: d.availableBytes,
			totalBytes: d.totalBytes,
			...(byEntries ? { inodesFree: d.inodesFree } : {})
		};
		if (p >= rules.diskPercent) {
			fire(
				'disk.high',
				d.mount,
				{
					severity: p >= 97 ? 'critical' : 'warning',
					title: byEntries
						? say('disk_inodes_high', { mount: d.mount, percent: p })
						: say('disk_high', { mount: d.mount, percent: p }),
					body: byEntries
						? say('disk_inodes_free', { free: d.inodesFree ?? 0 })
						: say('disk_free', { free: (d.availableBytes / 2 ** 30).toFixed(1) }),
					data
				},
				deps
			);
		} else if (p <= rules.diskPercent - 5) {
			resolve(
				'disk.high',
				d.mount,
				{ title: say('disk_ok', { mount: d.mount, percent: p }), data },
				deps
			);
		}
	}
	resolveMissing('disk.high', live, (k) => say('disk_gone', { mount: k }), deps);
}

// ---- app disk limits -----------------------------------------------------------------------------
/**
 * Apps with a disk limit: a warning and a critical share (`appDiskPercent`,
 * `appDiskCriticalPercent`), closed 5 points below the warning; an app that lost its limit (or was deleted) closes its alert.
 */
export function evaluateAppDisks(
	apps: { id: string; name: string; usedBytes: number; limitBytes: number }[],
	rules: Pick<NotifyRules, 'appDiskPercent' | 'appDiskCriticalPercent'>,
	deps: Deps = {}
): void {
	const live = new Set<string>();
	for (const a of apps) {
		if (a.limitBytes <= 0) continue;
		live.add(a.id);
		const p = Math.round((a.usedBytes / a.limitBytes) * 100);
		const data = { app: a.name, usedBytes: a.usedBytes, limitBytes: a.limitBytes, percent: p };
		if (p >= rules.appDiskPercent)
			fire(
				'app.disk',
				a.id,
				{
					severity: p >= rules.appDiskCriticalPercent ? 'critical' : 'warning',
					title: say('app_disk_high', { name: a.name, percent: p }),
					body: say('app_disk_used', {
						used: (a.usedBytes / 2 ** 20).toFixed(0),
						limit: (a.limitBytes / 2 ** 20).toFixed(0)
					}),
					data
				},
				deps
			);
		else if (p <= rules.appDiskPercent - HYSTERESIS_POINTS)
			resolve(
				'app.disk',
				a.id,
				{ title: say('app_disk_ok', { name: a.name, percent: p }), data },
				deps
			);
	}
	resolveMissing('app.disk', [...live], (k) => say('app_disk_gone', { name: k }), deps);
}

// ---- remote disks --------------------------------------------------------------------------------
const away = new Map<string, number>();
/** One missed minute is a hiccup (a reboot, a reconnect); the second in a row is an alert. */
export function evaluateRemoteDisks(
	disks: { name: string; mount: string; target: string; state: string; error: string | null }[],
	deps: Deps = {}
): void {
	for (const d of disks) {
		// unknown: the agent does not answer, which has its own alert
		if (d.state === 'unknown') continue;
		if (d.state === 'connected') {
			away.delete(d.name);
			resolve(
				'disk.disconnected',
				d.name,
				{ title: say('remote_disk_back', { mount: d.mount }) },
				deps
			);
			continue;
		}
		const misses = (away.get(d.name) ?? 0) + 1;
		away.set(d.name, misses);
		if (misses >= 2)
			fire(
				'disk.disconnected',
				d.name,
				{
					severity: 'critical',
					title: say('remote_disk_lost', { mount: d.mount }),
					body: d.error ?? say('no_answer', { target: d.target }),
					data: { mount: d.mount, target: d.target }
				},
				deps
			);
	}
	const names = disks.map((d) => d.name);
	for (const name of away.keys()) if (!names.includes(name)) away.delete(name);
	resolveMissing('disk.disconnected', names, (k) => say('remote_disk_removed', { name: k }), deps);
}

// ---- uploads to remote disks ----------------------------------------------------------------------
const stuck = new Map<string, { least: number; since: number }>();
/** No file fewer for this long: the upload does not go on. */
export const UPLOADS_STUCK_MS = 60 * 60_000;
export function resetUploads(): void {
	stuck.clear();
}

/**
 * Files written to a remote disk lie in a cache on this server until they are uploaded. When none
 * goes through for an hour (the quota is full, the server refuses to write, the line is down) the
 * backups made there are on this server only, and nobody was told (audit 2026-12-23).
 */
export function evaluateUploads(
	disks: { name: string; mount: string; pending: number | null }[],
	deps: Deps = {}
): void {
	const now = (deps.now ?? (() => new Date()))().getTime();
	for (const d of disks) {
		const known = stuck.get(d.name);
		// not known is not none: it goes on as it was
		const pending = d.pending ?? known?.least ?? 1;
		if (pending === 0) {
			stuck.delete(d.name);
			resolve(
				'disk.uploads',
				d.name,
				{ title: say('remote_disk_uploaded', { mount: d.mount }) },
				deps
			);
			continue;
		}
		if (!known || pending < known.least) {
			stuck.set(d.name, { least: pending, since: now });
			continue;
		}
		if (now - known.since >= UPLOADS_STUCK_MS)
			fire(
				'disk.uploads',
				d.name,
				{
					severity: 'warning',
					title: say('remote_disk_uploads', { mount: d.mount, count: pending }),
					body: say('remote_disk_uploads_body', {
						minutes: Math.round((now - known.since) / 60_000)
					}),
					data: { mount: d.mount, pending }
				},
				deps
			);
	}
	const names = disks.map((d) => d.name);
	for (const name of stuck.keys()) if (!names.includes(name)) stuck.delete(name);
	resolveMissing('disk.uploads', names, (k) => say('remote_disk_removed', { name: k }), deps);
}

// ---- cpu / memory, sustained ---------------------------------------------------------------------
type Sample = { at: number; v: number };
const windows: { cpu: Sample[]; mem: Sample[] } = { cpu: [], mem: [] };
export function resetWindows(): void {
	windows.cpu = [];
	windows.mem = [];
}
function sustained(
	win: { at: number; v: number }[],
	now: number,
	minutes: number,
	threshold: number,
	value: number
): boolean | null {
	win.push({ at: now, v: value });
	const span = minutes * 60_000;
	while (win.length && win[0].at < now - span) win.shift();
	if (!win.length || now - win[0].at < span * 0.8) return null; // not enough history yet
	return win.every((p) => p.v >= threshold);
}
export function evaluateStats(s: Stats, rules: NotifyRules, deps: Deps = {}): void {
	const now = (deps.now ?? (() => new Date()))().getTime();
	const cpu = sustained(windows.cpu, now, rules.sustainMinutes, rules.cpuPercent, s.cpu.usagePct);
	if (cpu === true)
		fire(
			'cpu.high',
			'cpu',
			{
				severity: 'warning',
				title: say('cpu_high', { percent: rules.cpuPercent, minutes: rules.sustainMinutes }),
				data: { percent: Math.round(s.cpu.usagePct) }
			},
			deps
		);
	else if (cpu === false && s.cpu.usagePct < rules.cpuPercent - 10)
		resolve(
			'cpu.high',
			'cpu',
			{ title: say('cpu_ok', { percent: Math.round(s.cpu.usagePct) }) },
			deps
		);
	const mp = pct(s.memory.usedBytes, s.memory.totalBytes);
	const mem = sustained(windows.mem, now, rules.sustainMinutes, rules.memoryPercent, mp);
	if (mem === true)
		fire(
			'memory.high',
			'memory',
			{
				severity: 'warning',
				title: say('memory_high', { percent: rules.memoryPercent, minutes: rules.sustainMinutes }),
				data: { percent: mp }
			},
			deps
		);
	else if (mem === false && mp < rules.memoryPercent - 10)
		resolve('memory.high', 'memory', { title: say('memory_ok', { percent: mp }) }, deps);
}

// ---- agent ---------------------------------------------------------------------------------------
let agentMisses = 0;
/**
 * Looked at every minute, from the panel's first one on: an agent that was down before the panel
 * started is told too. One missed minute is a restart or a slow answer.
 */
export function evaluateAgent(up: boolean, deps: Deps = {}): void {
	agentMisses = up ? 0 : agentMisses + 1;
	if (agentMisses === 1) return;
	if (!up)
		fire(
			'agent.down',
			'agent',
			{
				severity: 'critical',
				title: say('agent_down'),
				body: say('agent_down_body')
			},
			deps
		);
	else resolve('agent.down', 'agent', { title: say('agent_back') }, deps);
}

// ---- services ------------------------------------------------------------------------------------
type ServiceState = { name: string; active: string; sub: string; load: string };
/** Units systemd was starting again at the last look; seen so twice in a row, it is a loop. */
let restarting = new Set<string>();
/** `null`: the list could not be read, which says nothing about any service. */
export function evaluateServices(services: ServiceState[] | null, deps: Deps = {}): void {
	if (!services) return;
	const again = new Set(services.filter((s) => s.sub === 'auto-restart').map((s) => s.name));
	const failed = services.filter(
		(s) =>
			s.active === 'failed' || s.sub === 'failed' || (again.has(s.name) && restarting.has(s.name))
	);
	restarting = again;
	for (const s of failed)
		fire(
			'service.failed',
			s.name,
			{
				severity: 'critical',
				title: say('service_failed', { name: s.name }),
				data: { active: s.active, sub: s.sub }
			},
			deps
		);
	resolveMissing(
		'service.failed',
		failed.map((s) => s.name),
		(k) => say('service_back', { name: k }),
		deps
	);
}

// ---- certificates --------------------------------------------------------------------------------
/** "Renewal late" = closer to expiry than `certDays`; Caddy renews at 2/3 of lifetime, so this only fires when renewal keeps failing. */
export function evaluateCerts(
	certs: { domain: string; notAfter: string }[] | null,
	rules: NotifyRules,
	deps: Deps = {}
): void {
	if (!certs) return;
	const now = (deps.now ?? (() => new Date()))().getTime();
	const late: string[] = [];
	for (const c of certs) {
		const days = (Date.parse(c.notAfter) - now) / 86_400_000;
		if (days <= rules.certDays) {
			late.push(c.domain);
			fire(
				'cert.late',
				c.domain,
				{
					severity: days <= 2 ? 'critical' : 'warning',
					title:
						days < 0
							? say('cert_expired', { domain: c.domain })
							: say('cert_late', { domain: c.domain, days: Math.max(0, Math.floor(days)) }),
					data: { notAfter: c.notAfter, days: Math.floor(days) }
				},
				deps
			);
		}
	}
	resolveMissing('cert.late', late, (k) => say('cert_renewed', { domain: k }), deps);
}

// ---- logins --------------------------------------------------------------------------------------
export function evaluateLogins(db: Db, rules: NotifyRules, now: Date): void {
	const since = new Date(now.getTime() - 15 * 60_000).toISOString();
	const rows = db
		.select({ ip: loginAttempt.ip })
		.from(loginAttempt)
		.where(and(eq(loginAttempt.ok, false), gte(loginAttempt.at, since)))
		.all();
	const byIp = new Map<string, number>();
	for (const r of rows) byIp.set(r.ip, (byIp.get(r.ip) ?? 0) + 1);
	if (rows.length >= rules.failedLogins) {
		const top = [...byIp.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
		fire(
			'login.failed',
			'panel',
			{
				severity: 'warning',
				title: say('logins_failed', { count: rows.length }),
				body: top.map(([ip, n]) => `${ip}: ${n}`).join(', '),
				data: { count: rows.length, ips: Object.fromEntries(top) }
			},
			{ db, now: () => now }
		);
	} else if (rows.length === 0)
		resolve('login.failed', 'panel', { title: say('logins_quiet') }, { db, now: () => now });
}

// ---- site passwords ------------------------------------------------------------------------------
/**
 * Wrong passwords at a site that has one, as site-password.ts counted them: told like the failed
 * sign-ins of the panel, by the same number, and quiet again after a quarter of an hour without one.
 */
export function evaluateSitePasswords(
	tries: readonly SiteTries[],
	rules: NotifyRules,
	deps: Deps = {}
): void {
	for (const t of tries) {
		if (t.count < rules.failedLogins) continue;
		fire(
			'site.password',
			t.site,
			{
				severity: 'warning',
				title: say('site_password_tries', { site: t.site, count: t.count }),
				body: t.top.map(([ip, n]) => `${ip}: ${n}`).join(', '),
				data: { count: t.count, ips: Object.fromEntries(t.top) }
			},
			deps
		);
	}
	resolveMissing(
		'site.password',
		tries.map((t) => t.site),
		(site) => say('site_password_quiet', { site }),
		deps
	);
}

/** A name that is served with HTTPS and has had no certificate for this many looks (one an hour). */
export const CERT_MISSING_LOOKS = 2;
const certless = new Map<string, number>();
export function forgetCertless(): void {
	certless.clear();
}
/**
 * Names that never got a certificate. The rule above looks at the end of a certificate that is
 * there: a name whose first one cannot be had (its DNS points elsewhere, the issuer refuses) was
 * served without one for as long as nobody opened the page (audit 2026-12-23). One look without
 * is the time a new site takes to get its first.
 */
export function evaluateMissingCerts(
	rows: { domain: string; used: boolean; id: string | null; problem?: string | null }[] | null,
	deps: Deps = {}
): void {
	if (!rows) return;
	const without = rows.filter((r) => r.used && r.id === null).map((r) => r.domain);
	for (const domain of certless.keys()) if (!without.includes(domain)) certless.delete(domain);
	const late: string[] = [];
	for (const domain of without) {
		const looks = (certless.get(domain) ?? 0) + 1;
		certless.set(domain, looks);
		if (looks < CERT_MISSING_LOOKS) continue;
		late.push(domain);
		fire(
			'cert.missing',
			domain,
			{
				severity: 'warning',
				title: say('cert_missing', { domain }),
				body: say('cert_missing_body'),
				data: { domain }
			},
			deps
		);
	}
	resolveMissing('cert.missing', late, (k) => say('cert_there', { domain: k }), deps);
}

// ---- clock ---------------------------------------------------------------------------------------
let clockMisses = 0;
export function forgetClock(): void {
	clockMisses = 0;
}
/**
 * The clock is meant to follow a time server and does not. One look may fall right after a start,
 * before the first answer of the time server; two in a row (an hour apart) do not. With the
 * following switched off by the administrator nothing is expected of it.
 */
export function evaluateClock(
	clock: { ntp: boolean; ntpSynchronized: boolean } | null,
	deps: Deps = {}
): void {
	if (!clock) return;
	const off = clock.ntp && !clock.ntpSynchronized;
	clockMisses = off ? clockMisses + 1 : 0;
	if (clockMisses >= 2)
		fire(
			'clock.unsynced',
			'server',
			{ severity: 'warning', title: say('clock_unsynced'), body: say('clock_unsynced_body') },
			deps
		);
	else if (!off) resolve('clock.unsynced', 'server', { title: say('clock_synced') }, deps);
}

// ---- automatic security patches ------------------------------------------------------------------
type PatchRunSeen = { startedAt: string; result: string };
/**
 * The last run of the daily security patches that installs something (`download` only fetches).
 * A failed one stays open until a later run ends well: nobody looked at its log, and a server
 * went without patches for weeks (audit 2026-12-23).
 */
export function evaluatePatches(
	patches: { enabled: boolean; runs: readonly PatchRunSeen[] } | null,
	deps: Deps = {}
): void {
	if (!patches) return;
	const last = patches.runs.find((r) => r.result !== 'download' && r.result !== 'unknown');
	if (patches.enabled && last?.result === 'failed')
		fire(
			'patch.failed',
			'server',
			{
				severity: 'warning',
				title: say('patch_failed'),
				body: say('patch_failed_body'),
				data: { startedAt: last.startedAt }
			},
			deps
		);
	else if (!patches.enabled || last)
		resolve(
			'patch.failed',
			'server',
			{ title: say(patches.enabled ? 'patch_ok' : 'patch_off') },
			deps
		);
}

// ---- updates -------------------------------------------------------------------------------------
export function evaluateUpdates(
	summary: { count: number; security: number } | null,
	rules: NotifyRules,
	deps: Deps = {}
): void {
	if (!summary || !rules.notifySecurityUpdates) return;
	if (summary.security > 0)
		fire(
			'security.updates',
			'apt',
			{
				severity: 'warning',
				title: say('security_updates', { count: summary.security }),
				data: summary
			},
			deps
		);
	else resolve('security.updates', 'apt', { title: say('security_updates_done') }, deps);
}

/** The packages that came in need a restart of the server. */
export function evaluateReboot(
	required: boolean | null,
	rules: NotifyRules,
	deps: Deps = {}
): void {
	if (required === null) return;
	if (required && rules.notifySecurityUpdates)
		fire(
			'reboot.required',
			'server',
			{ severity: 'warning', title: say('reboot_required'), body: say('reboot_required_body') },
			deps
		);
	else resolve('reboot.required', 'server', { title: say('reboot_done') }, deps);
}

/** A repository of the plan that got no good backup for too long, whatever the reason. */
export function evaluateBackups(
	repos: {
		id: string;
		name: string;
		lastGoodAt: string | null;
		since: string;
		partialAt?: string | null;
	}[],
	staleHours: number,
	deps: Deps = {}
): void {
	const now = (deps.now ?? (() => new Date()))().getTime();
	const late = repos.filter(
		(r) => now - Date.parse(r.lastGoodAt ?? r.since) >= staleHours * 3_600_000
	);
	for (const r of late)
		fire(
			'backup.missed',
			r.id,
			{
				severity: 'critical',
				title: say('backup_missed', {
					repo: r.name,
					hours: Math.floor((now - Date.parse(r.lastGoodAt ?? r.since)) / 3_600_000)
				}),
				// backups were taken, but none of them whole: said, or it reads as "nothing ran"
				body: say(r.partialAt ? 'backup_missed_partial_body' : 'backup_missed_body'),
				data: { repo: r.name, lastGoodAt: r.lastGoodAt }
			},
			deps
		);
	resolveMissing(
		'backup.missed',
		late.map((r) => r.id),
		(id) => say('backup_back', { repo: repos.find((r) => r.id === id)?.name ?? id }),
		deps
	);
}

// ---- deploys / backups ---------------------------------------------------------------------------
export function onDeployFinished(
	target: 'app' | 'site',
	name: string,
	outcome: DeployOutcome,
	deps: Deps = {}
): void {
	const rules = getRules(deps.db);
	// the user stopped it and knows
	if (!rules.notifyDeploys || outcome.status === 'cancelled') return;
	const ok = outcome.status === 'ok';
	notify(
		'deploy.finished',
		{
			key: `${target}:${name}`,
			severity: ok ? 'info' : 'critical',
			title: ok
				? outcome.commit
					? say('deploy_ok_commit', { name, commit: outcome.commit.slice(0, 7) })
					: say('deploy_ok', { name })
				: outcome.status === 'rolled_back'
					? say('deploy_rolled_back', { name })
					: say('deploy_failed', { name }),
			body: outcome.error ?? '',
			data: { target, status: outcome.status, commit: outcome.commit }
		},
		deps
	);
}
export function onBackupFinished(
	run: {
		kind: string;
		repoId?: string | null;
		status: string;
		error: string | null;
		bytes: number;
		snapshotId: string | null;
	},
	deps: Deps = {}
): void {
	const rules = getRules(deps.db);
	if (!rules.notifyBackups || run.status === 'running') return;
	if (run.kind === 'forget' && run.status === 'ok') return;
	// the parts of a backup are told as one: the whole backup with its outcome
	if (run.kind === 'files' || run.kind.startsWith('db:') || /^(stack|container):/.test(run.kind))
		return;
	// the user stopped it and knows
	if (run.error === ('stopped' satisfies RunError)) return;
	const repo = run.repoId ? getRepo(run.repoId, deps.db)?.name : undefined;
	const label =
		run.kind === 'backup'
			? say('run_backup')
			: run.kind.startsWith('backup:stack:')
				? say('run_backup_of', { name: run.kind.slice(13) })
				: run.kind.startsWith('place:')
					? say('run_place', { name: run.kind.split(':').at(-1) ?? '' })
					: run.kind === 'check'
						? say('run_check')
						: run.kind === 'restore'
							? say('run_restore')
							: say('run_retention');
	notify(
		'backup.finished',
		{
			// one repository that works again says nothing about another one
			key: run.repoId ? `${run.repoId}:${run.kind}` : run.kind,
			severity:
				run.status === 'ok'
					? 'info'
					: run.status === 'warning' || run.status === 'partial'
						? 'warning'
						: 'critical',
			title:
				run.status === 'ok'
					? say('run_ok', { run: label })
					: run.status === 'warning'
						? say('run_warning', { run: label })
						: run.status === 'partial'
							? say('run_partial', { run: label })
							: say('run_failed', { run: label }),
			body:
				run.error === ('interrupted' satisfies RunError)
					? say('run_interrupted', { repo: repo ?? label })
					: [repo, run.error].filter(Boolean).join(': '),
			data: {
				kind: run.kind,
				repo: repo ?? null,
				status: run.status,
				bytes: run.bytes,
				snapshotId: run.snapshotId
			}
		},
		deps
	);
}

// ---- wiring --------------------------------------------------------------------------------------
/** Small tasks of every minute: their records are written together. */
const LIGHT = { light: true } as const;
let started = false;

/**
 * The disk limits of the apps against what their accounts use. Without the agent nothing is known:
 * open alerts stay as they are. They used to be closed as "the app has no limit any more" at every
 * restart of the agent and opened again a few minutes later (audit 2026-12-23).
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

export function startRules(): void {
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
	if (!fake()) startTimedRules();
	deployHooks.finished.push((target, name, outcome) => onDeployFinished(target, name, outcome));
	// an installed update marks its warning resolved at once, not at the next hourly check
	updateHooks.finished.push(async () =>
		evaluateUpdates(await updatesSummary().catch(() => null), getRules())
	);
	backupHooks.finished.push((run) => onBackupFinished(run));
}

function startTimedRules(): void {
	// sites and apps answer on their own schedule (1/5/15 minutes); the task picks the due checks
	schedule('rules.uptime', '* * * * *', () => runDueChecks(), LIGHT);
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
	// not under the E2E fake: a tick must not change what the tests see
	if (!fake()) schedule('store.updates', '41 4 * * *', () => checkStoreUpdates());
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
	// ran every five minutes past its cache on a server where nothing had changed (review). What
	// the panel itself changes drops the cache at once; this finds what was changed by hand.
	schedule('rules.security', '7,37 * * * *', async () => {
		if (agentReady()) await refreshFindings();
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
