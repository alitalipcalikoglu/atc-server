// Docker as the panel sees it: status, containers, logs, images/volumes and the install job, all
// through the agent. Under ATC_E2E_FAKE_STATS=1 an in-memory fake stands in for the engine.
import { agent } from '#lib/server/agent/client.js';
import { streamOp } from '#lib/server/agent/stream.js';
import { startJob, type Job } from '#lib/server/jobs.js';
import type { DockerContainer, OpParams, OpResult } from '#lib/shared/agent/ops.js';

export type DockerStatus = OpResult<'docker.status'>;
export type ContainerDetail = OpResult<'docker.container.inspect'>;
export type ContainerAction = OpParams<'docker.container.action'>['action'];
export type DockerImage = OpResult<'docker.images'>['images'][number];
export type DockerVolume = OpResult<'docker.volumes'>['volumes'][number];
export type ContainerStats = OpResult<'docker.stats'>['stats'][number];
export type PruneWhat = OpParams<'docker.prune'>['what'];
export type LogLine = { stream: 'out' | 'err'; line: string; at: string };
export const DOCKER_INSTALL_JOB = 'docker.install';
export const DOCKER_PULL_JOB = 'docker.pull';

const fake = () => process.env.ATC_E2E_FAKE_STATS === '1';

// ---- fake state --------------------------------------------------------------------------------
const fakeState = {
	installed: true,
	containers: new Map<string, DockerContainer>([
		[
			'c0ffee000001',
			{
				id: 'c0ffee000001',
				name: 'atc-pg',
				image: 'postgres:18',
				state: 'running',
				status: 'Up 3 hours',
				created: '2026-12-14T10:00:00.000Z',
				labels: { 'atc.managed': 'true' },
				ports: [{ ip: '127.0.0.1', host: 5432, container: 5432, proto: 'tcp' }],
				managed: true,
				composeProject: null
			}
		],
		[
			'c0ffee000002',
			{
				id: 'c0ffee000002',
				name: 'legacy-web',
				image: 'nginx:1.27',
				state: 'exited',
				status: 'Exited (0) 2 days ago',
				created: '2026-12-10T10:00:00.000Z',
				labels: {},
				ports: [],
				managed: false,
				composeProject: null
			}
		],
		[
			'c0ffee000003',
			{
				id: 'c0ffee000003',
				name: 'e2e-web',
				image: 'nginx:1.27',
				state: 'running',
				status: 'Up 5 minutes',
				created: '2026-12-14T11:00:00.000Z',
				labels: {},
				ports: [{ ip: '127.0.0.1', host: 8080, container: 80, proto: 'tcp' }],
				managed: false,
				composeProject: null
			}
		],
		[
			'c0ffee000004',
			{
				id: 'c0ffee000004',
				name: 'e2e-trash',
				image: 'nginx:1.27',
				state: 'exited',
				status: 'Exited (137) 1 hour ago',
				created: '2026-12-13T11:00:00.000Z',
				labels: {},
				ports: [],
				managed: false,
				composeProject: null
			}
		]
	]),
	images: [
		{
			id: 'aaaaaaaaaaaa',
			tags: ['postgres:18'],
			size: 420_000_000,
			created: '2026-12-01T00:00:00.000Z',
			dangling: false
		},
		{
			id: 'dddddddddddd',
			tags: ['nginx:1.27'],
			size: 190_000_000,
			created: '2026-11-20T00:00:00.000Z',
			dangling: false
		},
		{
			id: 'cccccccccccc',
			tags: ['busybox:1.37'],
			size: 4_000_000,
			created: '2026-11-10T00:00:00.000Z',
			dangling: false
		},
		{
			id: 'bbbbbbbbbbbb',
			tags: [],
			size: 90_000_000,
			created: '2026-11-01T00:00:00.000Z',
			dangling: true
		}
	] as DockerImage[],
	volumes: [
		{
			name: 'atc-pg-data',
			driver: 'local',
			mountpoint: '/var/lib/docker/volumes/atc-pg-data/_data',
			created: '2026-12-01T00:00:00.000Z',
			labels: {},
			inUse: true
		},
		{
			name: 'e2e-unused',
			driver: 'local',
			mountpoint: '/var/lib/docker/volumes/e2e-unused/_data',
			created: '2026-12-02T00:00:00.000Z',
			labels: {},
			inUse: false
		},
		{
			name: 'orphan',
			driver: 'local',
			mountpoint: '/var/lib/docker/volumes/orphan/_data',
			created: null,
			labels: {},
			inUse: false
		}
	] as DockerVolume[]
};

/** Test seam. */
export function fakeDocker(): typeof fakeState {
	return fakeState;
}

/** Fake lookup: the engine accepts an id or a container name. */
function fakeFind(ref: string): DockerContainer | undefined {
	return (
		fakeState.containers.get(ref) ?? [...fakeState.containers.values()].find((c) => c.name === ref)
	);
}

/** Fake seam for provisioning: a managed container (and its volume) appears like after `create`. */
export function fakeAddManaged(spec: {
	name: string;
	image: string;
	volume: string;
	port: number | null;
	containerPort: number;
	labels: Record<string, string>;
}): void {
	const id = `fake${(fakeState.containers.size + 1).toString(16).padStart(8, '0')}`;
	fakeState.containers.set(id, {
		id,
		name: spec.name,
		image: spec.image,
		state: 'running',
		status: 'Up 1 second',
		created: new Date().toISOString(),
		labels: { 'atc.managed': 'true', ...spec.labels },
		ports: spec.port
			? [{ ip: '127.0.0.1', host: spec.port, container: spec.containerPort, proto: 'tcp' }]
			: [],
		managed: true,
		composeProject: null
	});
	if (!fakeState.volumes.some((v) => v.name === spec.volume))
		fakeState.volumes.push({
			name: spec.volume,
			driver: 'local',
			mountpoint: `/var/lib/docker/volumes/${spec.volume}/_data`,
			created: new Date().toISOString(),
			labels: {},
			inUse: true
		});
}

/** Fake seam for destroying a managed database. */
export function fakeRemoveManaged(name: string, volume: string | null): void {
	const c = fakeFind(name);
	if (c) fakeState.containers.delete(c.id);
	if (volume) fakeState.volumes = fakeState.volumes.filter((v) => v.name !== volume);
}

// ---- status / install --------------------------------------------------------------------------
export async function dockerStatus(): Promise<DockerStatus> {
	if (fake()) {
		const all = [...fakeState.containers.values()];
		return {
			installed: fakeState.installed,
			running: fakeState.installed,
			version: fakeState.installed ? '29.10.2' : null,
			apiVersion: fakeState.installed ? '1.57' : null,
			containers: { total: all.length, running: all.filter((c) => c.state === 'running').length },
			images: fakeState.images.length
		};
	}
	return agent.call('docker.status', {}, { timeoutMs: 20_000 });
}

export function installDocker(): Job {
	return startJob(
		DOCKER_INSTALL_JOB,
		async (emit) => {
			if (fake()) {
				emit('$ apt-get install docker-ce');
				fakeState.installed = true;
				emit('docker 29.10.2 installed');
				return { ok: true, version: '29.10.2' };
			}
			return agent.call(
				'docker.install',
				{},
				{
					timeoutMs: 45 * 60_000,
					onEvent: (event, data) => {
						if (event === 'log') emit(String((data as { line?: string }).line ?? ''));
					}
				}
			);
		},
		{ exclusive: true }
	);
}

// ---- containers --------------------------------------------------------------------------------
export async function listContainers(all = true): Promise<DockerContainer[]> {
	if (fake()) return [...fakeState.containers.values()].filter((c) => all || c.state === 'running');
	return (await agent.call('docker.containers', { all, managed: false }, { timeoutMs: 20_000 }))
		.containers;
}

export async function inspectContainer(id: string): Promise<ContainerDetail> {
	if (fake()) {
		const c = fakeFind(id);
		if (!c) throw new Error('not found');
		return {
			id: c.id,
			name: c.name,
			image: c.image,
			state: c.state,
			status: c.status,
			startedAt: c.state === 'running' ? '2026-12-14T10:00:00.000Z' : null,
			exitCode: c.state === 'running' ? null : 0,
			restartPolicy: 'unless-stopped',
			env: ['POSTGRES_PASSWORD=***', 'PGDATA=/var/lib/postgresql/18/docker'],
			labels: c.labels,
			ports: c.ports,
			mounts: [{ type: 'volume', source: 'atc-pg-data', destination: '/var/lib/postgresql' }],
			networks: ['atc'],
			tty: false,
			health: c.state === 'running' ? 'healthy' : null
		};
	}
	return agent.call('docker.container.inspect', { id }, { timeoutMs: 20_000 });
}

export async function containerAction(id: string, action: ContainerAction): Promise<void> {
	if (fake()) {
		const c = fakeFind(id);
		if (!c) throw new Error('not found');
		if (action === 'remove') fakeState.containers.delete(c.id);
		else if (action === 'stop' || action === 'kill')
			Object.assign(c, { state: 'exited', status: 'Exited (0) just now' });
		else Object.assign(c, { state: 'running', status: 'Up 1 second' });
		return;
	}
	await agent.call(
		'docker.container.action',
		{ id, action, timeoutSec: 10 },
		{ timeoutMs: 180_000 }
	);
}

export async function containerLogs(
	id: string,
	tail = 200
): Promise<{ stream: 'out' | 'err'; line: string }[]> {
	if (fake())
		return [
			{ stream: 'out', line: 'database system is ready to accept connections' },
			{ stream: 'err', line: 'LOG:  checkpoint starting: time' }
		];
	return (await agent.call('docker.logs', { id, tail }, { timeoutMs: 60_000 })).lines;
}

export function followContainerLogs(id: string, onLine: (l: LogLine) => void): () => void {
	if (fake()) {
		let n = 0;
		const t = setInterval(
			() => onLine({ stream: 'out', line: `tick ${++n}`, at: new Date().toISOString() }),
			500
		);
		return () => clearInterval(t);
	}
	const stream = streamOp('docker.logs.follow', { id, tail: 50 }, (event, data) => {
		if (event !== 'log') return;
		const l = (data ?? {}) as Partial<LogLine>;
		if (typeof l.line === 'string' && (l.stream === 'out' || l.stream === 'err'))
			onLine({ stream: l.stream, line: l.line, at: l.at ?? new Date().toISOString() });
	});
	return stream.close;
}

export async function containerStats(ids?: string[]): Promise<ContainerStats[]> {
	if (fake())
		return [...fakeState.containers.values()]
			.filter((c) => c.state === 'running' && (!ids || ids.includes(c.id)))
			.map((c) => ({
				id: c.id,
				cpuPct: 1.5,
				memoryBytes: 150_000_000,
				memoryLimit: 0,
				netRx: 1024,
				netTx: 2048
			}));
	return (await agent.call('docker.stats', { ids }, { timeoutMs: 30_000 })).stats;
}

// ---- images / volumes / prune ------------------------------------------------------------------
export async function listImages(): Promise<DockerImage[]> {
	if (fake()) return [...fakeState.images];
	return (await agent.call('docker.images', {}, { timeoutMs: 30_000 })).images;
}

export async function listVolumes(): Promise<DockerVolume[]> {
	if (fake()) return [...fakeState.volumes];
	return (await agent.call('docker.volumes', {}, { timeoutMs: 60_000 })).volumes;
}

export async function removeImage(id: string): Promise<void> {
	if (fake()) {
		const img = fakeState.images.find((i) => i.id === id || i.tags.includes(id));
		if (!img) throw new Error('not found');
		fakeState.images = fakeState.images.filter((i) => i !== img);
		return;
	}
	await agent.call('docker.image.remove', { id }, { timeoutMs: 120_000 });
}

export async function removeVolume(name: string): Promise<void> {
	if (fake()) {
		fakeState.volumes = fakeState.volumes.filter((v) => v.name !== name);
		return;
	}
	await agent.call('docker.volume.remove', { name }, { timeoutMs: 120_000 });
}

export async function prune(what: PruneWhat): Promise<{ reclaimedBytes: number; deleted: number }> {
	if (fake()) {
		if (what === 'images') {
			const n = fakeState.images.filter((i) => i.dangling).length;
			fakeState.images = fakeState.images.filter((i) => !i.dangling);
			return { reclaimedBytes: 90_000_000 * n, deleted: n };
		}
		if (what === 'volumes') {
			const n = fakeState.volumes.filter((v) => !v.inUse).length;
			fakeState.volumes = fakeState.volumes.filter((v) => v.inUse);
			return { reclaimedBytes: 0, deleted: n };
		}
		if (what === 'containers') {
			let n = 0;
			for (const [id, c] of fakeState.containers) {
				if (c.state === 'running') continue;
				fakeState.containers.delete(id);
				n++;
			}
			return { reclaimedBytes: 0, deleted: n };
		}
		return { reclaimedBytes: 0, deleted: 0 };
	}
	const r = await agent.call('docker.prune', { what }, { timeoutMs: 600_000 });
	return { reclaimedBytes: r.reclaimedBytes, deleted: r.deleted };
}

export function pullImage(image: string): Job {
	return startJob(`${DOCKER_PULL_JOB}:${image}`, async (emit) => {
		if (fake()) {
			emit(`Pulling ${image}`);
			emit('Status: Downloaded newer image');
			const tag = image.includes(':') ? image : `${image}:latest`;
			if (!fakeState.images.some((i) => i.tags.includes(tag)))
				fakeState.images.push({
					id: `pull${fakeState.images.length}`.padEnd(12, '0'),
					tags: [tag],
					size: 12_000_000,
					created: new Date().toISOString(),
					dangling: false
				});
			return { ok: true, image };
		}
		let last = '';
		return agent.call(
			'docker.image.pull',
			{ image },
			{
				timeoutMs: 30 * 60_000,
				onEvent: (event, data) => {
					if (event !== 'progress') return;
					const p = data as { status: string; id?: string; current?: number; total?: number };
					const line = p.id
						? `${p.id}: ${p.status}${p.total ? ` ${Math.round(((p.current ?? 0) / p.total) * 100)}%` : ''}`
						: p.status;
					if (line !== last) emit(line);
					last = line;
				}
			}
		);
	});
}
