// The panel's own dependencies for Settings › Dependencies: what is installed, in which version,
// whether its service runs and whether apt (or the pinned restic release) has a newer one. Read-only:
// upgrades go through `apt.upgrade` with a package list and `restic.install`.
import { readFile } from 'node:fs/promises';
import { exec } from '../exec.ts';
import { AGENT_VERSION } from '../version.ts';
import { defineOp } from './registry.ts';
import { agentRequire, PM2_UNIT, unitActive as pm2UnitActive } from './pm2.ts';
import { installedVersion as resticVersion, RESTIC_VERSION } from './restic.ts';
import { rcloneVersion, RCLONE_VERSION } from './rclone.ts';
import { ON_DEMAND_PACKAGE_IDS, SYSTEM_PACKAGE_IDS } from '../../../src/lib/deps.ts';
import type { OpResult } from '../../../src/lib/shared/agent/ops.ts';

type Item = OpResult<'deps.status'>['items'][number];

/** apt-managed dependencies; the first installed package of the list counts (Docker ships as
 * docker-ce from Docker's repository or docker.io from Ubuntu). */
export const APT_DEPS: readonly { id: string; packages: readonly string[]; unit: string | null }[] =
	[
		{ id: 'caddy', packages: ['caddy'], unit: 'caddy' },
		{ id: 'docker', packages: ['docker-ce', 'docker.io'], unit: 'docker' },
		{ id: 'fail2ban', packages: ['fail2ban'], unit: 'fail2ban' },
		{ id: 'ufw', packages: ['ufw'], unit: 'ufw' },
		{ id: 'git', packages: ['git'], unit: null },
		...[...SYSTEM_PACKAGE_IDS, ...ON_DEMAND_PACKAGE_IDS].map((id) => ({
			id,
			packages: [id],
			unit: null
		}))
	];

/** `dpkg-query -W -f '${Package}\t${db:Status-Status}\t${Version}\n'` → installed package versions. */
export function parseDpkgQuery(text: string): Map<string, string> {
	const out = new Map<string, string>();
	for (const line of text.split('\n')) {
		const [name, status, version] = line.split('\t');
		if (name && status === 'installed' && version) out.set(name, version.trim());
	}
	return out;
}

/** `apt-cache policy <pkg>…` → candidate version per package (null for "(none)" or unknown). */
export function parseAptPolicy(text: string): Map<string, string | null> {
	const out = new Map<string, string | null>();
	let current: string | null = null;
	for (const line of text.split('\n')) {
		const head = /^(\S+):$/.exec(line);
		if (head) {
			current = head[1]!;
			continue;
		}
		const cand = /^\s+Candidate:\s*(\S+)/.exec(line);
		if (cand && current) out.set(current, cand[1] === '(none)' ? null : cand[1]!);
	}
	return out;
}

async function unitIsActive(unit: string): Promise<boolean> {
	const r = await exec('systemctl', ['is-active', unit], { okCodes: [0, 3, 4] });
	return r.stdout.trim() === 'active';
}

async function aptItems(): Promise<Item[]> {
	const names = APT_DEPS.flatMap((d) => d.packages);
	// dpkg-query exits 1 when a name is unknown but still prints the rest; apt-cache exits 0 anyway
	const installed = parseDpkgQuery(
		(
			await exec(
				'dpkg-query',
				['-W', '-f', '${Package}\t${db:Status-Status}\t${Version}\n', ...names],
				{
					okCodes: [0, 1]
				}
			)
		).stdout
	);
	const candidates = parseAptPolicy(
		(await exec('apt-cache', ['policy', ...names], { timeoutMs: 60_000 })).stdout
	);
	const items: Item[] = [];
	for (const d of APT_DEPS) {
		const pkg = d.packages.find((p) => installed.has(p)) ?? d.packages[0]!;
		const version = installed.get(pkg) ?? null;
		if (version === null && (ON_DEMAND_PACKAGE_IDS as readonly string[]).includes(d.id)) continue;
		items.push({
			id: d.id,
			source: 'apt',
			package: pkg,
			installed: version !== null,
			version,
			candidate: version === null ? null : (candidates.get(pkg) ?? null),
			unit: d.unit,
			active: d.unit && version !== null ? await unitIsActive(d.unit) : null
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
	if (refresh) await exec('apt-get', ['update', '-qq'], { timeoutMs: 300_000, worker: true });
	const restic = await resticVersion();
	const rclone = await rcloneVersion();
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
			active: await pm2UnitActive()
		},
		...(await aptItems()),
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
				])
	];
	return { items, checkedAt: new Date().toISOString() };
});
