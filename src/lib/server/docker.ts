// Docker as the panel sees it: status, containers, logs, images/volumes and the install job, all
// through the agent. Under ATC_E2E_FAKE_STATS=1 an in-memory fake stands in for the engine.
import { stripVTControlCharacters } from 'node:util';
import { fake } from '#lib/server/fake.js';
import { agent } from '#lib/server/agent/client.js';
import { swapContainer } from '#lib/server/container-swap.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { imageRepo } from '#lib/docker-image.js';
import { Cached } from '#lib/server/cache.js';
import { followOp, type FollowEnd } from '#lib/server/agent/stream.js';
import { noStopFromHere, startJob, type Job } from '#lib/server/jobs.js';
import { imageInUse } from '#lib/docker.js';
import type { DockerContainer, OpParams, OpResult } from '#lib/shared/agent/ops.js';

export type DockerStatus = OpResult<'docker.status'>;
export type ContainerDetail = OpResult<'docker.container.inspect'>;
export type ContainerAction = OpParams<'docker.container.action'>['action'];
export type DockerImage = OpResult<'docker.images'>['images'][number];
export type DockerVolume = OpResult<'docker.volumes'>['volumes'][number];
export type DockerNetwork = OpResult<'docker.networks'>['networks'][number];
export type RestartPolicy = NonNullable<OpParams<'docker.container.create'>['restartPolicy']>;
export type ContainerStats = OpResult<'docker.stats'>['stats'][number];
export type PruneWhat = OpParams<'docker.prune'>['what'];
export type LogLine = { stream: 'out' | 'err'; line: string; at: string };
export const DOCKER_INSTALL_JOB = 'docker.install';
export const DOCKER_PULL_JOB = 'docker.pull';

/** Limits of the fake containers, by name. */
const fakeLimitsOf = new Map<string, { memoryBytes: number; nanoCpus: number }>();
const limitsOf = (i: ContainerCreateInput) => ({
	memoryBytes: i.memoryBytes,
	nanoCpus: i.nanoCpus
});

// ---- fake state --------------------------------------------------------------------------------
const fakeState = {
	buildCache: { count: 3, bytes: 420_000_000 },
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
				composeProject: null,
				addresses: [],
				hostNetwork: false,
				imageUpdate: false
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
				composeProject: null,
				addresses: [],
				hostNetwork: false,
				imageUpdate: false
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
				labels: { 'atc.kind': 'container' },
				ports: [{ ip: '127.0.0.1', host: 8080, container: 80, proto: 'tcp' }],
				managed: false,
				composeProject: null,
				addresses: [],
				hostNetwork: false,
				imageUpdate: false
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
				composeProject: null,
				addresses: [],
				hostNetwork: false,
				imageUpdate: false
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
	] as DockerVolume[],
	networks: [
		{
			id: 'bbbbbb000001',
			name: 'bridge',
			driver: 'bridge',
			scope: 'local',
			internal: false,
			subnet: '172.17.0.0/16',
			containers: ['legacy-web'],
			builtin: true,
			managed: false
		},
		{
			id: 'aaaaaa000001',
			name: 'atc',
			driver: 'bridge',
			scope: 'local',
			internal: false,
			subnet: '172.18.0.0/16',
			// long on purpose: the list must not squeeze the name column
			containers: [
				'atc-pg',
				'e2e-web',
				...Array.from({ length: 8 }, (_, i) => `e2e-network-member-${i}`)
			],
			builtin: false,
			managed: true
		},
		{
			id: 'eeeeee000001',
			name: 'e2e-idle',
			driver: 'bridge',
			scope: 'local',
			internal: true,
			subnet: '172.19.0.0/16',
			containers: [],
			builtin: false,
			managed: true
		}
	] as DockerNetwork[],
	/** Compose files of the fake stacks, by project name. */
	compose: new Map<string, string>()
};

/** Ids of fake containers never repeat, even after removals. */
let fakeSeq = 0;

/** Test seam. */
export function fakeDocker(): typeof fakeState {
	return fakeState;
}

/** Fake lookup: the engine accepts an id or a container name. */
/** Networks the create/edit form gave a fake container, by name. */
const fakeNetworksOf = new Map<string, string[]>();
function fakeFind(ref: string): DockerContainer | undefined {
	return (
		fakeState.containers.get(ref) ?? [...fakeState.containers.values()].find((c) => c.name === ref)
	);
}

/** Fake seam for provisioning: a managed container (and its volume) appears like after `create`. */
export function fakeAddManaged(spec: {
	name: string;
	image: string;
	volume: string | null;
	port: number | null;
	containerPort: number;
	labels: Record<string, string>;
	composeProject?: string;
	/** A port inside that is not published. */
	exposed?: number;
	imageUpdate?: boolean;
}): void {
	const id = `fake${(++fakeSeq).toString(16).padStart(8, '0')}`;
	fakeState.containers.set(id, {
		id,
		name: spec.name,
		image: spec.image,
		state: 'running',
		status: 'Up 1 second',
		created: new Date().toISOString(),
		labels: { 'atc.managed': spec.composeProject ? 'false' : 'true', ...spec.labels },
		ports: spec.port
			? [{ ip: '127.0.0.1', host: spec.port, container: spec.containerPort, proto: 'tcp' }]
			: spec.exposed
				? [{ ip: null, host: null, container: spec.exposed, proto: 'tcp' }]
				: [],
		managed: !spec.composeProject,
		composeProject: spec.composeProject ?? null,
		addresses: ['172.18.0.9'],
		hostNetwork: false,
		imageUpdate: spec.imageUpdate ?? false
	});
	if (!spec.volume) return;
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
			images: fakeState.images.length,
			keepsRunning: true,
			swarm: false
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
/** `images: false`: without the name behind a bare image id and the update flag (addresses only). */
export async function listContainers(all = true, images = true): Promise<DockerContainer[]> {
	if (fake()) return [...fakeState.containers.values()].filter((c) => all || c.state === 'running');
	return (
		await agent.call(
			'docker.containers',
			{ all, managed: false, ...(images ? {} : { images: false }) },
			{ timeoutMs: 20_000 }
		)
	).containers;
}

export async function inspectContainer(id: string): Promise<ContainerDetail> {
	if (fake()) {
		const c = fakeFind(id);
		if (!c) throw new AgentError('not_found', 'not found');
		return {
			id: c.id,
			name: c.name,
			image: c.image,
			state: c.state,
			status: c.status,
			created: c.created,
			startedAt: c.state === 'running' ? '2026-12-14T10:00:00.000Z' : null,
			exitCode: c.state === 'running' ? null : 0,
			restartPolicy: 'unless-stopped',
			env: ['POSTGRES_PASSWORD=***', 'PGDATA=/var/lib/postgresql/18/docker'],
			imageEnv: ['PGDATA=/var/lib/postgresql/18/docker'],
			cmd: [],
			labels: c.labels,
			ports: c.ports,
			mounts: [{ type: 'volume', source: 'atc-pg-data', destination: '/var/lib/postgresql' }],
			networks: fakeNetworksOf.get(c.name) ?? ['atc'],
			...fakeLimitsOf.get(c.name),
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
	const { lines } = await agent.call('docker.logs', { id, tail }, { timeoutMs: 60_000 });
	return lines.map((l) => ({ ...l, line: stripVTControlCharacters(l.line) }));
}

export function followContainerLogs(
	id: string,
	onLine: (l: LogLine) => void,
	onEnd?: (end: FollowEnd) => void
): () => void {
	if (fake()) {
		let n = 0;
		const t = setInterval(
			() => onLine({ stream: 'out', line: `tick ${++n}`, at: new Date().toISOString() }),
			500
		);
		return () => clearInterval(t);
	}
	return followOp(
		'docker.logs.follow',
		{ id, tail: 50 },
		(event, data) => {
			if (event !== 'log') return;
			const l = (data ?? {}) as Partial<LogLine>;
			if (typeof l.line === 'string' && (l.stream === 'out' || l.stream === 'err'))
				onLine({
					stream: l.stream,
					line: stripVTControlCharacters(l.line),
					at: l.at ?? new Date().toISOString()
				});
		},
		onEnd
	);
}

/** Every running container's stats, from the engine. */
async function readStats(): Promise<ContainerStats[]> {
	if (fake())
		return [...fakeState.containers.values()]
			.filter((c) => c.state === 'running')
			.map((c) => ({
				id: c.id,
				cpuPct: 1.5,
				memoryBytes: 150_000_000,
				memoryLimit: 0,
				netRx: 1024,
				netTx: 2048
			}));
	return (await agent.call('docker.stats', {}, { timeoutMs: 30_000 })).stats;
}

/**
 * The one collector of container stats: the Docker page, the container pages and the minute
 * history sample all read the same reading, taken at most every 20 seconds, so more viewers or more
 * pages never ask the engine more often.
 */
const statsCache = new Cached('docker.stats', ['docker'], 20_000, readStats);

/** Stats of the running containers (`ids`: only these, by full or short id). */
export async function containerStats(ids?: string[]): Promise<ContainerStats[]> {
	const all = await statsCache.get();
	if (!ids) return all;
	const wanted = new Set(ids.flatMap((id) => [id, id.slice(0, 12)]));
	return all.filter((s) => wanted.has(s.id) || wanted.has(s.id.slice(0, 12)));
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

export async function createVolume(name: string): Promise<void> {
	if (fake()) {
		if (fakeState.volumes.some((v) => v.name === name)) throw new Error('volume exists');
		fakeState.volumes.push({
			name,
			driver: 'local',
			mountpoint: `/var/lib/docker/volumes/${name}/_data`,
			created: new Date().toISOString(),
			labels: {},
			inUse: false
		});
		return;
	}
	await agent.call('docker.volume.create', { name }, { timeoutMs: 60_000 });
}

export async function listNetworks(): Promise<DockerNetwork[]> {
	if (fake()) return [...fakeState.networks];
	return (await agent.call('docker.networks', { containers: true }, { timeoutMs: 60_000 }))
		.networks;
}
/** Only the network names (for pickers): no inspect per network. */
export async function networkNames(): Promise<string[]> {
	if (fake()) return fakeState.networks.map((n) => n.name);
	return (
		await agent.call('docker.networks', { containers: false }, { timeoutMs: 60_000 })
	).networks.map((n) => n.name);
}

export async function createNetwork(name: string, internal: boolean): Promise<void> {
	if (fake()) {
		if (fakeState.networks.some((n) => n.name === name)) throw new Error('network exists');
		fakeState.networks.push({
			id: `n${fakeState.networks.length.toString(16).padStart(11, '0')}`,
			name,
			driver: 'bridge',
			scope: 'local',
			internal,
			subnet: `172.${20 + fakeState.networks.length}.0.0/16`,
			containers: [],
			builtin: false,
			managed: true
		});
		return;
	}
	await agent.call('docker.network.create', { name, internal }, { timeoutMs: 60_000 });
}

export async function updateNetwork(
	name: string,
	internal: boolean,
	newName: string = name
): Promise<void> {
	if (fake()) {
		const n = fakeState.networks.find((x) => x.name === name);
		if (!n) throw new Error('network not found');
		if (newName !== name && fakeState.networks.some((x) => x.name === newName))
			throw new Error('network exists');
		n.internal = internal;
		n.name = newName;
		return;
	}
	await agent.call(
		'docker.network.update',
		{ name, internal, ...(newName !== name ? { newName } : {}) },
		{ timeoutMs: 60_000 }
	);
}

export type ImageHit = OpResult<'docker.image.search'>['images'][number];
export type ImageTag = OpResult<'docker.image.tags'>['tags'][number];

const FAKE_TAGS: Record<string, string[]> = {
	nginx: ['latest', '1.27', '1.27-alpine', '1.26'],
	'nginx/unit': ['latest', '1.34'],
	redis: ['latest', '8', '7.4']
};
/** Docker Hub tags of a repository, newest first; cached for ten minutes per repository. */
const tagsCache = new Cached('docker.tags', ['docker'], 10 * 60_000, async (name: string) => {
	if (fake())
		return (FAKE_TAGS[name] ?? []).map((t) => ({ name: t, updatedAt: '2026-12-01T00:00:00.000Z' }));
	return (await agent.call('docker.image.tags', { name, limit: 50 }, { timeoutMs: 30_000 })).tags;
});
export const listImageTags = (name: string): Promise<ImageTag[]> => tagsCache.get(name);

export type ImageConfig = OpResult<'docker.image.config'>;
const FAKE_CONFIGS: Record<string, Partial<ImageConfig>> = {
	redis: {
		ports: [{ port: 6379, proto: 'tcp' }],
		volumes: ['/data']
	},
	postgres: {
		ports: [{ port: 5432, proto: 'tcp' }],
		volumes: ['/var/lib/postgresql']
	},
	alpine: { shellOnly: true },
	'acme/amd64-only': { supported: false, architectures: ['amd64'] }
};
/** Registry config of an image, cached: anonymous registry reads are rate-limited. */
const configCache = new Cached(
	'docker.image-config',
	['docker'],
	30 * 60_000,
	async (image: string) => {
		if (fake()) {
			const config = FAKE_CONFIGS[imageRepo(image)];
			if (!config) throw new AgentError('not_found', 'image not found');
			return {
				supported: true,
				architectures: ['arm64'],
				shellOnly: false,
				env: [],
				ports: [],
				volumes: [],
				...config
			};
		}
		return agent.call('docker.image.config', { image }, { timeoutMs: 45_000 });
	}
);
export const imageConfig = (image: string): Promise<ImageConfig> => configCache.get(image);

export async function searchImages(term: string): Promise<ImageHit[]> {
	if (fake()) {
		const all: ImageHit[] = [
			{ name: 'nginx', description: 'Official build of Nginx.', stars: 21448, official: true },
			{ name: 'nginx/unit', description: 'NGINX Unit app server.', stars: 120, official: false },
			{
				name: 'redis',
				description: 'Redis is an open source key-value store.',
				stars: 13000,
				official: true
			}
		];
		return all.filter((i) => i.name.includes(term.toLowerCase()));
	}
	return (await agent.call('docker.image.search', { term, limit: 15 }, { timeoutMs: 30_000 }))
		.images;
}

export async function removeNetwork(name: string): Promise<void> {
	if (fake()) {
		fakeState.networks = fakeState.networks.filter((n) => n.name !== name);
		return;
	}
	await agent.call('docker.network.remove', { name }, { timeoutMs: 60_000 });
}

export async function removeVolume(name: string): Promise<void> {
	if (fake()) {
		fakeState.volumes = fakeState.volumes.filter((v) => v.name !== name);
		return;
	}
	await agent.call('docker.volume.remove', { name }, { timeoutMs: 120_000 });
}

/** Build cache no build is using: what cleaning it up would free. */
export async function buildCacheUsage(): Promise<{ count: number; bytes: number }> {
	if (fake()) return fakeState.buildCache;
	return agent.call('docker.buildCache', {}, { timeoutMs: 130_000 });
}

/** `volumes`: the names of the ones to remove (`cleanableVolumes`), for `volumes` and `all`. */
export async function prune(
	what: PruneWhat | 'all',
	volumes: string[] = []
): Promise<{ reclaimedBytes: number; deleted: number; kept: number }> {
	if (what === 'all') {
		// stopped containers first so their images and volumes count as unused
		const parts = [];
		for (const w of ['containers', 'images', 'buildCache', 'volumes'] as const)
			parts.push(await prune(w, volumes));
		return {
			reclaimedBytes: parts.reduce((n, p) => n + p.reclaimedBytes, 0),
			deleted: parts.reduce((n, p) => n + p.deleted, 0),
			kept: parts.reduce((n, p) => n + p.kept, 0)
		};
	}
	if (fake()) {
		if (what === 'buildCache') {
			const was = fakeState.buildCache;
			fakeState.buildCache = { count: 0, bytes: 0 };
			return { reclaimedBytes: was.bytes, deleted: was.count, kept: 0 };
		}
		if (what === 'images') {
			const n = fakeState.images.filter((i) => i.dangling).length;
			fakeState.images = fakeState.images.filter((i) => !i.dangling);
			return { reclaimedBytes: 90_000_000 * n, deleted: n, kept: 0 };
		}
		if (what === 'unusedImages') {
			const containers = [...fakeState.containers.values()];
			const gone = fakeState.images.filter((i) => !imageInUse(i, containers));
			fakeState.images = fakeState.images.filter((i) => imageInUse(i, containers));
			return {
				reclaimedBytes: gone.reduce((n, i) => n + i.size, 0),
				deleted: gone.length,
				kept: 0
			};
		}
		if (what === 'volumes') {
			const n = fakeState.volumes.length;
			fakeState.volumes = fakeState.volumes.filter((v) => v.inUse || !volumes.includes(v.name));
			return { reclaimedBytes: 0, deleted: n - fakeState.volumes.length, kept: 0 };
		}
		if (what === 'containers') {
			let n = 0;
			for (const [id, c] of fakeState.containers) {
				if (c.state === 'running' || c.labels['atc.database']) continue;
				fakeState.containers.delete(id);
				n++;
			}
			return { reclaimedBytes: 0, deleted: n, kept: 0 };
		}
		return { reclaimedBytes: 0, deleted: 0, kept: 0 };
	}
	const r = await agent.call(
		'docker.prune',
		what === 'volumes' ? { what, names: volumes } : { what },
		{ timeoutMs: 600_000 }
	);
	return { reclaimedBytes: r.reclaimedBytes, deleted: r.deleted, kept: r.kept ?? 0 };
}

export const DOCKER_CREATE_JOB = 'docker.create';
export type ContainerCreateInput = {
	/** Overrides the image's default command. */
	cmd?: string[];
	name: string;
	image: string;
	env: Record<string, string>;
	ports: { host: number; container: number; proto: 'tcp' | 'udp' }[];
	volumes: { name: string; path: string }[];
	restartPolicy: RestartPolicy;
	/** At least one; the first is the container's primary network. */
	networks: string[];
	/** 0: no limit. */
	memoryBytes: number;
	nanoCpus: number;
};
export const DOCKER_RECREATE_JOB = 'docker.recreate';
/** Creates a container with the panel's label; the image and the networks are there already. */
export function placeContainer(
	input: ContainerCreateInput,
	start = true,
	a: Pick<typeof agent, 'call'> = agent
): Promise<{ id: string }> {
	return a.call(
		'docker.container.create',
		{
			name: input.name,
			image: input.image,
			env: input.env,
			...(input.cmd?.length ? { cmd: input.cmd } : {}),
			labels: { 'atc.kind': 'container' },
			ports: input.ports,
			volumes: input.volumes,
			binds: [],
			network: input.networks[0],
			extraNetworks: input.networks.slice(1),
			restartPolicy: input.restartPolicy,
			memoryBytes: input.memoryBytes,
			nanoCpus: input.nanoCpus,
			start
		},
		{ timeoutMs: 180_000 }
	);
}
/** Pulls the image if needed and creates + starts a panel-managed container, as a job. */
export function createContainer(input: ContainerCreateInput): Job {
	return startJob(
		`${DOCKER_CREATE_JOB}:${input.name}`,
		async (emit, signal) => {
			if (fake()) {
				if (fakeFind(input.name)) throw new Error(`container ${input.name} already exists`);
				emit(`Pulling ${input.image}`);
				emit(`Creating ${input.name}`);
				fakeNetworksOf.set(input.name, input.networks);
				fakeLimitsOf.set(input.name, limitsOf(input));
				fakeAddManaged({
					name: input.name,
					image: input.image,
					volume: input.volumes[0]?.name ?? `${input.name}-data`,
					port: input.ports[0]?.host ?? null,
					containerPort: input.ports[0]?.container ?? 80,
					labels: { 'atc.kind': 'container', 'atc.restart': input.restartPolicy }
				});
				emit(`Started ${input.name}`);
				return { ok: true };
			}
			await agent.call('docker.network.ensure', { name: 'atc' }, { timeoutMs: 60_000 });
			emit(`Pulling ${input.image}`);
			let last = '';
			await agent.call(
				'docker.image.pull',
				{ image: input.image },
				{
					timeoutMs: 30 * 60_000,
					signal,
					onEvent: (event, data) => {
						if (event !== 'progress') return;
						const p = data as { id?: string; status: string };
						const line = p.id ? `${p.id}: ${p.status}` : p.status;
						if (line !== last) emit(line);
						last = line;
					}
				}
			);
			// the image is here: from now on a container is being made
			noStopFromHere(signal);
			emit(`Creating ${input.name}`);
			const r = await placeContainer(input);
			emit(`Started ${input.name} (${r.id})`);
			return { ok: true, id: r.id };
		},
		{ exclusive: true, cancellable: true }
	);
}

/**
 * The volumes of the form and the ones the image made for itself: those have no name a form shows,
 * and the next container would start on empty ones.
 */
export function withUnnamedVolumes(
	wanted: ContainerCreateInput['volumes'],
	mounts: readonly { type: string; source: string; destination: string }[]
): ContainerCreateInput['volumes'] {
	const kept = mounts.filter(
		(x) =>
			x.type === 'volume' &&
			/^[a-f0-9]{64}$/.test(x.source) &&
			!wanted.some((v) => v.path === x.destination)
	);
	return [...wanted, ...kept.map((x) => ({ name: x.source, path: x.destination }))];
}

/**
 * Replaces a container with one built from `input` under the same name (image, ports, env,
 * volumes, restart policy, network); the old one runs on when the new one cannot be created.
 */
export function recreateContainer(
	current: { id: string; name: string },
	input: ContainerCreateInput
): Job {
	return startJob(
		`${DOCKER_RECREATE_JOB}:${current.name}`,
		async (emit, signal) => {
			if (fake()) {
				const c = fakeFind(current.id);
				if (!c) throw new Error('not found');
				emit(`Stopping ${current.name}`);
				emit(`Removing ${current.name}`);
				fakeState.containers.delete(c.id);
				emit(`Pulling ${input.image}`);
				emit(`Creating ${current.name}`);
				fakeNetworksOf.set(current.name, input.networks);
				fakeLimitsOf.set(current.name, limitsOf(input));
				fakeAddManaged({
					name: current.name,
					image: input.image,
					volume: input.volumes[0]?.name ?? null,
					port: input.ports[0]?.host ?? null,
					containerPort: input.ports[0]?.container ?? 80,
					labels: { ...c.labels, 'atc.kind': 'container', 'atc.restart': input.restartPolicy }
				});
				emit(`Started ${current.name}`);
				return { ok: true };
			}
			emit(`Pulling ${input.image}`);
			await agent.call(
				'docker.image.pull',
				{ image: input.image },
				{ timeoutMs: 30 * 60_000, signal }
			);
			// the image is here: from now on the container is being replaced
			noStopFromHere(signal);
			const { state, mounts } = await agent.call(
				'docker.container.inspect',
				{ id: current.id },
				{ timeoutMs: 20_000 }
			);
			const r = await swapContainer(
				agent,
				{ name: current.name, state },
				() =>
					placeContainer({
						...input,
						name: current.name,
						volumes: withUnnamedVolumes(input.volumes, mounts)
					}),
				emit
			);
			emit(`Started ${current.name} (${r.id})`);
			return { ok: true, id: r.id };
		},
		{ exclusive: true, cancellable: true }
	);
}

/** Fake seams for compose stacks: containers of a project appear and disappear with up/down. */
export function fakeCompose(): Map<string, string> {
	return fakeState.compose;
}
export function fakeComposeUp(project: string, services: string[]): void {
	// the data of the project, which stays when it is taken down without its volumes
	const data = `${project}_data`;
	if (services.length && !fakeState.volumes.some((v) => v.name === data))
		fakeState.volumes.push({
			name: data,
			driver: 'local',
			mountpoint: `/var/lib/docker/volumes/${data}/_data`,
			created: new Date().toISOString(),
			labels: { 'com.docker.compose.project': project },
			inUse: true
		});
	for (const svc of services)
		if (!fakeFind(`${project}-${svc}-1`))
			fakeAddManaged({
				name: `${project}-${svc}-1`,
				image: `${svc}:latest`,
				volume: null,
				port: null,
				containerPort: 80,
				labels: { 'com.docker.compose.project': project, 'com.docker.compose.service': svc },
				composeProject: project,
				exposed: /^(db|postgres|redis|cache)$/.test(svc) ? 5432 : 80,
				// a service of this name plays the part of one with a newer image on disk
				imageUpdate: svc === 'outdated'
			});
}
/** What an update does: no container of the project runs an old image any more. */
export function fakeImagesCurrent(project: string): void {
	for (const c of fakeState.containers.values())
		if (c.composeProject === project) c.imageUpdate = false;
}
export function fakeComposeDown(project: string, volumes = false): void {
	for (const c of [...fakeState.containers.values()])
		if (c.composeProject === project) fakeState.containers.delete(c.id);
	fakeState.volumes = fakeState.volumes.flatMap((v) =>
		v.labels['com.docker.compose.project'] !== project
			? [v]
			: volumes
				? []
				: [{ ...v, inUse: false }]
	);
}

export function pullImage(image: string): Job {
	return startJob(
		`${DOCKER_PULL_JOB}:${image}`,
		async (emit, signal) => {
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
					signal,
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
		},
		{ cancellable: true }
	);
}
