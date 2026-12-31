// Docker through the Engine API on /var/run/docker.sock (root-only: access to the socket is root on
// the host, so only the agent talks to it). Panel-managed containers carry `atc.managed=true` and
// publish ports on 127.0.0.1 only; user compose projects go through the `docker compose` CLI after
// the normalized config has been checked for root-equivalent settings. Research: docs/research/docker.md.
import { defineOp } from './registry.ts';
import { existsSync } from 'node:fs';
import { installed, forgetVersion, version, json, api } from './docker-engine.ts';
import { jobStep } from './stream.ts';
import { log } from '../log.ts';
import { mkdir, writeFile } from 'node:fs/promises';
import { platform } from '../os/index.ts';
import { read } from '../os/files.ts';
import { writeRootFile } from '../root-file.ts';
import { isDeepStrictEqual } from 'node:util';
import { exec } from '../exec.ts';
import { forgetStarts } from '../os/units.ts';
export * from './docker-engine.ts';
export * from './compose-judge.ts';
export * from './docker-compose.ts';
export * from './docker-containers.ts';
export * from './docker-stats.ts';
export * from './docker-exec.ts';
export * from './docker-logs.ts';
export * from './docker-images.ts';
export * from './docker-prune.ts';
export * from './docker-networks.ts';

// ---- status / install --------------------------------------------------------------------------
type EngineInfo = {
	DockerRootDir?: string;
	LiveRestoreEnabled?: boolean;
	Swarm?: { LocalNodeState?: string };
};
/** What Docker says of itself that the panel plans with: where its data is, how it restarts. */
export function engineFacts(info: EngineInfo): {
	dataRoot?: string;
	keepsRunning?: boolean;
	swarm: boolean;
} {
	const dataRoot = info.DockerRootDir?.startsWith('/')
		? info.DockerRootDir.replace(/\/+$/, '') || undefined
		: undefined;
	return {
		...(dataRoot ? { dataRoot } : {}),
		...(typeof info.LiveRestoreEnabled === 'boolean'
			? { keepsRunning: info.LiveRestoreEnabled }
			: {}),
		swarm: (info.Swarm?.LocalNodeState ?? 'inactive') !== 'inactive'
	};
}

/** The settings of a Docker the panel installs; a file that is there already is left alone. */
export const DAEMON_SETTINGS = {
	// default bind address: published ports stay on loopback unless Caddy fronts them
	ip: '127.0.0.1',
	// `ip` is for Docker's own bridge; every Compose project and every network made
	// later is a bridge of its own and takes its default from here
	'default-network-opts': {
		bridge: { 'com.docker.network.bridge.host_binding_ipv4': '127.0.0.1' }
	},
	'log-driver': 'json-file',
	'log-opts': { 'max-size': '10m', 'max-file': '3' },
	// The containers run on while Docker itself is restarted, as an upgrade of its package does:
	// without it every one of them was stopped and started again. Tried on Docker 29.10
	// (2026-12-24): the containers keep their start time, the rules of DOCKER-USER stay, and
	// published ports and names answer again as soon as Docker is back.
	'live-restore': true,
	// Every Compose project has a network of its own, and with what Docker takes by itself there is
	// room for about thirty: the next app failed with "all predefined address pools have been fully
	// subnetted". Its own ranges, and 512 small networks beside them. Tried on Docker 29.1
	// (2026-12-31): networks that are there stay as they are.
	'default-address-pools': [
		{ base: '172.17.0.0/16', size: 16 },
		{ base: '172.18.0.0/16', size: 16 },
		{ base: '172.19.0.0/16', size: 16 },
		{ base: '172.20.0.0/14', size: 16 },
		{ base: '172.24.0.0/14', size: 16 },
		{ base: '172.28.0.0/14', size: 16 },
		{ base: '192.168.0.0/16', size: 20 },
		{ base: '10.210.0.0/15', size: 24 }
	]
} as const;

/** The settings file with room for more networks, or null: it is not as an earlier panel wrote it. */
export function withMoreNetworks(text: string): string | null {
	const ours: Record<string, unknown> = DAEMON_SETTINGS;
	const pools = 'default-address-pools';
	try {
		const now = JSON.parse(text) as Record<string, unknown>;
		// three shapes were written over time, each with a part of what is written now
		const asWritten =
			['ip', 'log-driver', 'log-opts'].every((key) => key in now) &&
			Object.entries(now).every(([key, value]) => isDeepStrictEqual(value, ours[key]));
		return asWritten && !(pools in now) ? daemonFile({ ...now, [pools]: ours[pools] }) : null;
	} catch {
		return null;
	}
}
const daemonFile = (settings: object): string => JSON.stringify(settings, null, 2) + '\n';
const DAEMON_FILE = '/etc/docker/daemon.json';

/**
 * A Docker an earlier panel installed gets it too. Docker reads it when it starts the next time: it
 * is not restarted for this.
 */
export async function moreNetworks(): Promise<boolean> {
	const next = withMoreNetworks(await read(DAEMON_FILE));
	if (next === null) return false;
	// said on its command line as well, Docker would not start with it in the file
	const { stdout } = await exec('systemctl', ['cat', 'docker'], { timeoutMs: 10_000 });
	if (stdout.includes('default-address-pool')) return false;
	await writeRootFile(DAEMON_FILE, next);
	return true;
}

defineOp('docker.status', async () => {
	const isInstalled = await installed();
	const empty = { containers: { total: 0, running: 0 }, images: 0 };
	if (!isInstalled)
		return { installed: false, running: false, version: null, apiVersion: null, ...empty };
	try {
		forgetVersion();
		const v = await version();
		const info = json<
			{
				Containers: number;
				ContainersRunning: number;
				Images: number;
				ServerVersion: string;
			} & EngineInfo
		>(await api('GET', '/info'));
		return {
			installed: true,
			running: true,
			version: info.ServerVersion,
			apiVersion: v,
			containers: { total: info.Containers, running: info.ContainersRunning },
			images: info.Images,
			...engineFacts(info)
		};
	} catch {
		return { installed: true, running: false, version: null, apiVersion: null, ...empty };
	}
});

defineOp('docker.install', async (_p, ctx) => {
	const step = jobStep(ctx);
	await platform().installDocker(step, (line) => ctx.emit('log', { line }));
	// default bind address: published ports stay on loopback unless Caddy fronts them
	if (!existsSync(DAEMON_FILE)) {
		await mkdir('/etc/docker', { recursive: true });
		await writeFile(DAEMON_FILE, daemonFile(DAEMON_SETTINGS), { mode: 0o644 });
		await forgetStarts('docker');
		await step('systemctl', ['restart', 'docker'], { timeoutMs: 120_000 });
	}
	await forgetStarts('docker');
	await step('systemctl', ['enable', '--now', 'docker'], { timeoutMs: 120_000 });
	forgetVersion();
	// ports the VPN guards were closed in the host's firewall only while there was no Docker to
	// pass it by: from now on its chain holds them too (loaded here: that module reads this one)
	await (await import('./vpn-guards.ts')).restoreDockerGuards();
	let ver: string | null;
	try {
		await version();
		ver = json<{ ServerVersion: string }>(await api('GET', '/info')).ServerVersion;
	} catch {
		ver = null;
	}
	log.info({ version: ver }, 'docker installed');
	return { ok: true as const, version: ver };
});
