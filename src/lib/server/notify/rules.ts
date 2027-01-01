// Rule evaluators: pure `evaluate*` functions turn facts into fire/resolve calls. What calls them, and
// how often, is in panel/schedules.ts. Thresholds live in the `notify_rules` setting.
import { diskPercent } from '#lib/shared/disk-percent.js';
import { runKind, type RunError } from '#lib/backups.js';
import { HYSTERESIS_POINTS } from '#lib/notifications.js';
import type { DeployOutcome } from '#lib/server/apps/deploy-context.js';
import type { Db } from '#lib/server/db/index.js';
import { loginAttempt } from '#lib/server/db/schema.js';
import {
	fire,
	getRules,
	notify,
	type NotifyRules,
	resolve,
	resolveMissing
} from '#lib/server/notify/events.js';
import type { SiteTries } from '#lib/server/sites/site-password.js';
import type { Stats } from '#lib/shared/stats.js';
import { say } from './text.js';
import { and, eq, gte } from 'drizzle-orm';

type Deps = { db?: Db; now?: () => Date };
const pct = (used: number, total: number) => (total > 0 ? Math.round((used / total) * 100) : 0);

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
		 * were closed as "the disk was removed".
		 */
		unmeasured?: readonly string[];
	} = {}
): void {
	const live: string[] = [...(deps.unmeasured ?? [])];
	for (const d of disks) {
		if (d.totalBytes < 1_000_000_000 && d.mount !== '/') continue; // tmpfs & friends
		live.push(d.mount);
		const bytes = Math.round(diskPercent(d));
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

const stuck = new Map<string, { least: number; since: number }>();
/** No file fewer for this long: the upload does not go on. */
export const UPLOADS_STUCK_MS = 60 * 60_000;
export function resetUploads(): void {
	stuck.clear();
}

/**
 * Files written to a remote disk lie in a cache on this server until they are uploaded. When none
 * goes through for an hour (the quota is full, the server refuses to write, the line is down) the
 * backups made there are on this server only, and nobody was told.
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
		// counted before the clock was set back
		if (now < known.since) known.since = now;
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
	// readings from before the clock was set back say nothing about the last minutes
	if (win.length && win[win.length - 1].at > now) win.length = 0;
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

type ServiceState = { name: string; active: string; sub: string; load: string };
/** Units systemd was starting again at the last look; seen so twice in a row, it is a loop. */
let restarting = new Set<string>();
/** Units that ran well at the last look. */
let calm = new Set<string>();
/**
 * Not judged here: a task and a remote disk of the panel have alerts of their own (the task's says
 * what the owner chose to hear), and what somebody ran once by hand or a session of a user is no
 * service of the server.
 */
const NOT_A_SERVICE = /^(?:atc-(?:task|disk)-|run-|user@|user-runtime-dir@|session-)/;
/** `null`: the list could not be read, which says nothing about any service. */
export function evaluateServices(services: ServiceState[] | null, deps: Deps = {}): void {
	if (!services) return;
	const own = services.filter((s) => !NOT_A_SERVICE.test(s.name));
	const again = new Set(own.filter((s) => s.sub === 'auto-restart').map((s) => s.name));
	const failed = own.filter(
		(s) =>
			s.active === 'failed' || s.sub === 'failed' || (again.has(s.name) && restarting.has(s.name))
	);
	restarting = again;
	const well = new Set(own.filter((s) => s.active === 'active').map((s) => s.name));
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
		[
			...failed.map((s) => s.name),
			// one that keeps ending is up for a moment in between, and after a start of the panel it is
			// not known yet whether it does: it is back once it was seen well twice in a row
			...again,
			...own.filter((s) => well.has(s.name) && !calm.has(s.name)).map((s) => s.name)
		],
		(k) => say('service_back', { name: k }),
		deps
	);
	calm = well;
}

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

/**
 * How long something has to be wrong before it is told: about the hour between two full looks. By
 * the clock and not by the number of looks, which come closer together while an alert is open.
 */
export const LASTING_MS = 55 * 60_000;
/** Names without a certificate, and since when. */
const certless = new Map<string, number>();
export function forgetCertless(): void {
	certless.clear();
}
/**
 * Names that never got a certificate. The rule above looks at the end of a certificate that is
 * there: a name whose first one cannot be had (its DNS points elsewhere, the issuer refuses) was
 * served without one for as long as nobody opened the page. One look without
 * is the time a new site takes to get its first.
 */
export function evaluateMissingCerts(
	rows: { domain: string; used: boolean; id: string | null; problem?: string | null }[] | null,
	deps: Deps = {}
): void {
	if (!rows) return;
	const now = (deps.now ?? (() => new Date()))().getTime();
	const without = rows.filter((r) => r.used && r.id === null).map((r) => r.domain);
	for (const domain of certless.keys()) if (!without.includes(domain)) certless.delete(domain);
	for (const domain of without) {
		const since = Math.min(certless.get(domain) ?? now, now);
		certless.set(domain, since);
		if (now - since < LASTING_MS) continue;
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
	// not `late`: that count begins anew with the panel, and an open alert ended with "obtained" at
	// its first look while there still was no certificate
	resolveMissing('cert.missing', without, (k) => say('cert_there', { domain: k }), deps);
}

let clockOffSince: number | null = null;
export function forgetClock(): void {
	clockOffSince = null;
}
/**
 * The clock is meant to follow a time server and does not. One look may fall right after a start,
 * before the first answer of the time server; one that is still so an hour later does not. With the
 * following switched off by the administrator nothing is expected of it.
 */
export function evaluateClock(
	clock: { ntp: boolean; ntpSynchronized: boolean } | null,
	deps: Deps = {}
): void {
	if (!clock) return;
	const off = clock.ntp && !clock.ntpSynchronized;
	const now = (deps.now ?? (() => new Date()))().getTime();
	clockOffSince = off ? Math.min(clockOffSince ?? now, now) : null;
	if (clockOffSince !== null && now - clockOffSince >= LASTING_MS)
		fire(
			'clock.unsynced',
			'server',
			{ severity: 'warning', title: say('clock_unsynced'), body: say('clock_unsynced_body') },
			deps
		);
	else if (!off) resolve('clock.unsynced', 'server', { title: say('clock_synced') }, deps);
}

type PatchRunSeen = { startedAt: string; result: string };
/**
 * The last run of the daily security patches that installs something (`download` only fetches).
 * A failed one stays open until a later run ends well: nobody looked at its log, and a server
 * went without patches for weeks.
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

export function evaluateUpdates(
	summary: { count: number; security: number; outside: readonly string[] } | null,
	rules: NotifyRules,
	deps: Deps = {}
): void {
	if (!summary) return;
	if (!rules.notifySecurityUpdates) {
		// nobody is told of these any more: what is open would stay so for good
		for (const key of ['outside', 'apt'])
			resolve('security.updates', key, { title: say('updates_unwatched') }, deps);
		return;
	}
	if (summary.outside.length)
		fire(
			'security.updates',
			'outside',
			{
				severity: 'warning',
				title: say('outside_updates', { packages: summary.outside.join(', ') }),
				body: say('outside_updates_body'),
				data: { packages: summary.outside }
			},
			deps
		);
	else resolve('security.updates', 'outside', { title: say('outside_updates_done') }, deps);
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
	else
		resolve(
			'reboot.required',
			'server',
			{ title: say(required ? 'updates_unwatched' : 'reboot_done') },
			deps
		);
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
		(id, data) => {
			const repo = repos.find((r) => r.id === id);
			// the plan or the repository was switched off: nothing got better (before: "up to date again")
			return repo
				? say('backup_back', { repo: repo.name })
				: say('backup_unwatched', { repo: typeof data.repo === 'string' ? data.repo : id });
		},
		deps
	);
}

export function onDeployFinished(
	target: 'app' | 'site' | 'stack',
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
/** A push whose deploy could not even be started after several tries: nobody waits for it any more. */
export function onPushGivenUp(
	{ kind, targetId }: { kind: 'app' | 'site' | 'stack'; targetId: string },
	error: string
): void {
	notify('deploy.finished', {
		key: `${kind}:${targetId}`,
		severity: 'critical',
		title: say('deploy_never_started', { name: targetId }),
		body: say('deploy_never_started_body', { error }),
		data: { target: kind, status: 'failed', commit: null }
	});
}
export function onBackupFinished(
	run: {
		kind: string;
		repoId?: string | null;
		/** The name of that repository. */
		repo?: string;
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
	const { repo } = run;
	const of = runKind(run.kind);
	const label =
		run.kind === 'backup'
			? say('run_backup')
			: of.kind === 'backupStack' || of.kind === 'backupBefore'
				? say('run_backup_of', { name: of.name })
				: of.kind === 'place'
					? say('run_place', { name: of.name })
					: run.kind === 'check'
						? say('run_check')
						: run.kind === 'restore'
							? say('run_restore')
							: say('run_retention');
	// the repository is whole; what the rehearsal left out has its reason in the text
	const untried = run.kind === 'check' && run.status === 'partial';
	notify(
		'backup.finished',
		{
			// one repository that works again says nothing about another one
			key: run.repoId ? `${run.repoId}:${run.kind}` : run.kind,
			severity:
				run.status === 'ok' || untried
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
							? say(untried ? 'run_untried' : 'run_partial', { run: label })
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
