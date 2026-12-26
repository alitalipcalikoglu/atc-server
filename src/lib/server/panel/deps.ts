// Settings › Dependencies: the panel's own dependencies (Caddy, Docker, pm2, Node, restic, the firewall,
// fail2ban, git, the agent and the panel itself) with versions, service state and the newest version
// known locally; per-row upgrades through the package job or the restic installer. Under
// ATC_E2E_FAKE_STATS=1 a fixed list stands in for the agent.
import { fake } from '#lib/server/fake.js';
import { agent } from '#lib/server/agent/client.js';
import { Cached } from '#lib/server/platform/cache.js';
import { installRestic } from '#lib/server/backup/backups.js';
import { DISK_JOB, installRclone, RCLONE_JOB } from '#lib/server/host/remote-disks.js';
import { jobHooks, runningJob, startJob, type Job } from '#lib/server/platform/jobs.js';
import { APT_JOB, runUpgrade } from '#lib/server/host/system.js';
import { CURRENT_VERSION, peekUpdate } from '#lib/server/panel/updates.js';
import {
	DEPENDENCY_IDS,
	dependencyState,
	hasNewer,
	isSystemPackage,
	SYSTEM_PACKAGE_IDS,
	type DependencyId,
	type DependencyView
} from '#lib/shared/deps.js';
import type { OpResult } from '#lib/shared/agent/ops.js';

export type DependenciesData = {
	items: DependencyView[];
	checkedAt: string;
	/** Id of the upgrade job still running when the page loaded, if any. */
	jobId: string | null;
};
type RawItem = OpResult<'deps.status'>['items'][number];

export const RESTIC_JOB = 'restic.install';

const isId = (id: string): id is DependencyId =>
	(DEPENDENCY_IDS as readonly string[]).includes(id) || isSystemPackage(id);

function toView(raw: RawItem): DependencyView | null {
	if (!isId(raw.id)) return null;
	const state = dependencyState(raw);
	const newer = raw.installed && hasNewer(raw.version, raw.candidate);
	return {
		...raw,
		id: raw.id,
		state,
		// panel pieces are upgraded from the Updates tab, never row by row
		updatable: newer && raw.source !== 'panel'
	};
}

function panelItem(): DependencyView {
	const peek = peekUpdate();
	const candidate = peek?.updateAvailable && peek.latest ? peek.latest.version : null;
	return {
		id: 'panel',
		source: 'panel',
		package: null,
		installed: true,
		version: CURRENT_VERSION,
		candidate,
		unit: 'atc-panel',
		active: true,
		state: 'running',
		updatable: false
	};
}

const FAKE_ITEMS: RawItem[] = [
	{
		id: 'agent',
		source: 'panel',
		package: null,
		installed: true,
		version: CURRENT_VERSION,
		candidate: null,
		unit: 'atc-agent',
		active: true
	},
	{
		id: 'node',
		source: 'panel',
		package: null,
		installed: true,
		version: 'v26.15.0',
		candidate: null,
		unit: null,
		active: null
	},
	{
		id: 'pm2',
		source: 'panel',
		package: null,
		installed: true,
		version: '6.0.14',
		candidate: null,
		unit: 'pm2-root.service',
		active: true
	},
	{
		id: 'caddy',
		source: 'package',
		package: 'caddy',
		installed: true,
		version: '2.10.0',
		candidate: '2.10.2',
		unit: 'caddy',
		active: true
	},
	{
		id: 'docker',
		source: 'package',
		package: 'docker-ce',
		installed: true,
		version: '5:28.3.2-1~ubuntu.22.04~jammy',
		candidate: '5:28.3.2-1~ubuntu.22.04~jammy',
		unit: 'docker',
		active: true
	},
	{
		id: 'fail2ban',
		source: 'package',
		package: 'fail2ban',
		installed: true,
		version: '0.11.2-6',
		candidate: '0.11.2-6',
		unit: 'fail2ban',
		active: false
	},
	{
		id: 'firewall',
		source: 'package',
		package: 'ufw',
		installed: true,
		version: '0.36.1-4ubuntu0.1',
		candidate: '0.36.1-4ubuntu0.1',
		unit: 'ufw',
		active: true
	},
	{
		id: 'git',
		source: 'package',
		package: 'git',
		installed: true,
		version: '1:2.34.1-1ubuntu1.15',
		candidate: '1:2.34.1-1ubuntu1.15',
		unit: null,
		active: null
	},
	{
		id: 'restic',
		source: 'release',
		package: null,
		installed: false,
		version: null,
		candidate: '0.20.0',
		unit: null,
		active: null
	},
	...SYSTEM_PACKAGE_IDS.map((id): RawItem => ({
		id,
		source: 'package',
		package: id,
		installed: true,
		version: '1.0-1ubuntu1',
		candidate: '1.0-1ubuntu1',
		unit: null,
		active: null
	}))
];
let fakeUpgraded = false;

// `deps.status` queries the package manager and the release APIs (up to 90 s): cached for the tab, dropped by its
// "Yenile", by "Kontrol et" (which also refreshes the package index) and after an upgrade job.
const depsCache = new Cached('deps.status', ['settings'], 30 * 60_000, () =>
	agent.call('deps.status', { refresh: false }, { timeoutMs: 90_000 })
);
// a package upgrade or a restic install (from this tab or the backups page) changes the versions
jobHooks.finished.push((j) => {
	// and so does the first remote disk of a kind
	if ([APT_JOB, RESTIC_JOB, RCLONE_JOB].includes(j.kind) || j.kind.startsWith(`${DISK_JOB}:`))
		depsCache.invalidate();
});
async function depsStatus(
	refresh: boolean,
	signal?: AbortSignal
): Promise<OpResult<'deps.status'>> {
	if (!refresh) return depsCache.get();
	const value = await agent.call(
		'deps.status',
		{ refresh: true },
		{ timeoutMs: 360_000, ...(signal ? { signal } : {}) }
	);
	depsCache.set(value);
	return value;
}

export const DEPS_CHECK_JOB = 'deps.check';

/** Reads every version again (`apt update` first): a job, as a slow mirror takes minutes. */
export function checkDependencies(): Job {
	return startJob(
		DEPS_CHECK_JOB,
		async (emit, signal) => {
			emit('apt-get update');
			await loadDependencies(true, signal);
			emit('versions read');
		},
		{ exclusive: true, cancellable: true }
	);
}

export async function loadDependencies(
	refresh = false,
	signal?: AbortSignal
): Promise<DependenciesData> {
	// the fake "finds" the caddy update again on every refresh, so each E2E run starts the same
	if (fake() && refresh) fakeUpgraded = false;
	const raw = fake()
		? {
				items: FAKE_ITEMS.map((i) =>
					i.id === 'caddy' && fakeUpgraded ? { ...i, version: i.candidate } : i
				),
				checkedAt: new Date().toISOString()
			}
		: await depsStatus(refresh, signal);
	const items = [panelItem(), ...raw.items.map(toView).filter((v) => v !== null)];
	return {
		items,
		checkedAt: raw.checkedAt,
		jobId: (runningJob(APT_JOB) ?? runningJob(RESTIC_JOB) ?? runningJob(RCLONE_JOB))?.id ?? null
	};
}

/** Starts the upgrade job of one dependency; the caller audits and follows the job. */
export function upgradeDependency(item: DependencyView): Job {
	if (item.source === 'release') return item.id === 'rclone' ? installRclone() : installRestic();
	if (item.source !== 'package' || !item.package)
		throw new Error(`${item.id} is not upgradable here`);
	const pkg = item.package;
	return startJob(
		APT_JOB,
		async (emit) => {
			const r = await runUpgrade(emit, [pkg]);
			if (fake() && item.id === 'caddy') fakeUpgraded = true;
			return r;
		},
		{ exclusive: true }
	);
}
