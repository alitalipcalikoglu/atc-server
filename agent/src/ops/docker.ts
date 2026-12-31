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
	'live-restore': true
} as const;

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
	if (!existsSync('/etc/docker/daemon.json')) {
		await mkdir('/etc/docker', { recursive: true });
		await writeFile('/etc/docker/daemon.json', JSON.stringify(DAEMON_SETTINGS, null, 2) + '\n', {
			mode: 0o644
		});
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
