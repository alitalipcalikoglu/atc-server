// The panel's own dependencies for Settings › Dependencies: what is installed, in which version,
// whether its service runs and whether the package manager (or the pinned restic release) has a newer
// one. Read-only: upgrades go through `packages.upgrade` with a package list and `restic.install`.
import { readFile } from 'node:fs/promises';
import { exec } from '../exec.ts';
import { AGENT_VERSION } from '../version.ts';
import { defineOp } from './registry.ts';
import { agentRequire, atRest, PM2_UNIT, unitActive as pm2UnitActive } from './pm2.ts';
import { installedVersion as resticVersion, RESTIC_VERSION } from './restic-install.ts';
import { rcloneVersion, RCLONE_VERSION } from './rclone.ts';
import { platform } from '../os/index.ts';
import { filterChosen } from '../caddy-bin.ts';
import { CADDY_FILTER } from '../../../src/lib/shared/caddy-filter.ts';
import {
	ON_DEMAND_PACKAGE_IDS,
	PACKAGED_IDS,
	type PackagedId
} from '../../../src/lib/shared/deps.ts';
import type { OpResult } from '../../../src/lib/shared/agent/ops.ts';

type Item = OpResult<'deps.status'>['items'][number];

/** Dependencies that run as a service of their own. */
const unitOf = (id: PackagedId): string | null =>
	id === 'firewall'
		? platform().firewall.unit
		: id === 'caddy' || id === 'docker' || id === 'fail2ban'
			? id
			: null;

async function unitIsActive(unit: string): Promise<boolean> {
	const r = await exec('systemctl', ['is-active', unit], { okCodes: [0, 3, 4] });
	return r.stdout.trim() === 'active';
}

async function packageItems(): Promise<Item[]> {
	const { packages, packageNames } = platform();
	const wanted = PACKAGED_IDS.flatMap((id) => {
		const names = packageNames[id];
		return names ? [{ id, names }] : [];
	});
	const names = wanted.flatMap((d) => d.names);
	const installed = await packages.installed(names);
	const candidates = await packages.candidates(names);
	const items: Item[] = [];
	for (const d of wanted) {
		const pkg = d.names.find((p) => installed.has(p)) ?? d.names[0]!;
		const version = installed.get(pkg) ?? null;
		if (version === null && (ON_DEMAND_PACKAGE_IDS as readonly string[]).includes(d.id)) continue;
		const unit = unitOf(d.id);
		items.push({
			id: d.id,
			source: 'package',
			package: pkg,
			installed: version !== null,
			version,
			candidate: version === null ? null : (candidates.get(pkg) ?? null),
			unit,
			active: unit && version !== null ? await unitIsActive(unit) : null
		});
	}
	return items;
}

async function pm2Version(): Promise<string | null> {
	try {
		return (
			JSON.parse(await readFile(agentRequire.resolve('pm2/package.json'), 'utf8')) as {
				version: string;
			}
		).version;
	} catch {
		return null;
	}
}

defineOp('deps.status', async ({ refresh }) => {
	if (refresh) await platform().packages.refresh();
	const restic = await resticVersion();
	const rclone = await rcloneVersion();
	const filter = await filterChosen();
	const pm2Active = await pm2UnitActive();
	const items: Item[] = [
		{
			id: 'agent',
			source: 'panel',
			package: null,
			installed: true,
			version: AGENT_VERSION,
			candidate: null,
			unit: 'atc-agent',
			active: true
		},
		{
			id: 'node',
			source: 'panel',
			package: null,
			installed: true,
			version: process.version,
			candidate: null,
			unit: null,
			active: null
		},
		{
			id: 'pm2',
			source: 'panel',
			package: null,
			installed: true,
			version: await pm2Version(),
			candidate: null,
			unit: PM2_UNIT,
			active: pm2Active,
			// with no app under it pm2 is stopped until the first one starts: that is not a fault
			...(!pm2Active && (await atRest()) ? { resting: true } : {})
		},
		...(await packageItems()),
		{
			id: 'restic',
			source: 'release',
			package: null,
			installed: restic !== null,
			version: restic,
			candidate: RESTIC_VERSION,
			unit: null,
			active: null
		},
		// only there once a remote disk needed it
		...(rclone === null
			? []
			: [
					{
						id: 'rclone',
						source: 'release' as const,
						package: null,
						installed: true,
						version: rclone,
						candidate: RCLONE_VERSION,
						unit: null,
						active: null
					}
				]),
		// and once a site was given a request limit or the firewall
		...(filter === null
			? []
			: [
					{
						id: 'caddy-filter',
						source: 'release' as const,
						package: null,
						installed: true,
						version: filter.version,
						candidate: CADDY_FILTER.version,
						unit: null,
						active: null
					}
				])
	];
	return { items, checkedAt: new Date().toISOString() };
});
