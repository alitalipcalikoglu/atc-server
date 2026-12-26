// Docker as the panel sees it: status, containers, logs, images/volumes and the install job, all
// through the agent (docker-fake.ts stands in for it in the browser tests).
import { stripVTControlCharacters } from 'node:util';
import { fake } from '#lib/server/fake.js';
import { agentOr } from '#lib/server/agent/checked.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { swapContainer } from '#lib/server/docker/container-swap.js';
import { Cached } from '#lib/server/platform/cache.js';
import { followOp, type FollowEnd } from '#lib/server/agent/stream.js';
import { noStopFromHere, startJob, type Job } from '#lib/server/platform/jobs.js';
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

const standIn = () => import('#lib/server/docker/docker-fake.js').then((f) => f.fakeAgent);
/** The agent; in the browser tests a stand-in with an engine in memory, held to the same answers. */
const engine: AgentLike = { call: (op, params, opts) => agentOr(standIn).call(op, params, opts) };

// ---- status / install --------------------------------------------------------------------------
export async function dockerStatus(): Promise<DockerStatus> {
	return engine.call('docker.status', {}, { timeoutMs: 20_000 });
}

export function installDocker(): Job {
	return startJob(
		DOCKER_INSTALL_JOB,
		async (emit) => {
			return engine.call(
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
	return (
		await engine.call(
			'docker.containers',
			{ all, managed: false, ...(images ? {} : { images: false }) },
			{ timeoutMs: 20_000 }
		)
	).containers;
}

export async function inspectContainer(id: string): Promise<ContainerDetail> {
	return engine.call('docker.container.inspect', { id }, { timeoutMs: 20_000 });
}

export async function containerAction(id: string, action: ContainerAction): Promise<void> {
	await engine.call(
		'docker.container.action',
		{ id, action, timeoutSec: 10 },
		{ timeoutMs: 180_000 }
	);
}

export async function containerLogs(
	id: string,
	tail = 200
): Promise<{ stream: 'out' | 'err'; line: string }[]> {
	const { lines } = await engine.call('docker.logs', { id, tail }, { timeoutMs: 60_000 });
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
	return (await engine.call('docker.stats', {}, { timeoutMs: 30_000 })).stats;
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
	return (await engine.call('docker.images', {}, { timeoutMs: 30_000 })).images;
}

export async function listVolumes(): Promise<DockerVolume[]> {
	return (await engine.call('docker.volumes', {}, { timeoutMs: 60_000 })).volumes;
}

export async function removeImage(id: string): Promise<void> {
	await engine.call('docker.image.remove', { id }, { timeoutMs: 120_000 });
}

export async function createVolume(name: string): Promise<void> {
	await engine.call('docker.volume.create', { name }, { timeoutMs: 60_000 });
}

export async function listNetworks(): Promise<DockerNetwork[]> {
	return (await engine.call('docker.networks', { containers: true }, { timeoutMs: 60_000 }))
		.networks;
}
/** Only the network names (for pickers): no inspect per network. */
export async function networkNames(): Promise<string[]> {
	return (
		await engine.call('docker.networks', { containers: false }, { timeoutMs: 60_000 })
	).networks.map((n) => n.name);
}

export async function createNetwork(name: string, internal: boolean): Promise<void> {
	await engine.call('docker.network.create', { name, internal }, { timeoutMs: 60_000 });
}

export async function updateNetwork(
	name: string,
	internal: boolean,
	newName: string = name
): Promise<void> {
	await engine.call(
		'docker.network.update',
		{ name, internal, ...(newName !== name ? { newName } : {}) },
		{ timeoutMs: 60_000 }
	);
}

export type ImageHit = OpResult<'docker.image.search'>['images'][number];
export type ImageTag = OpResult<'docker.image.tags'>['tags'][number];

/** Docker Hub tags of a repository, newest first; cached for ten minutes per repository. */
const tagsCache = new Cached('docker.tags', ['docker'], 10 * 60_000, async (name: string) => {
	return (await engine.call('docker.image.tags', { name, limit: 50 }, { timeoutMs: 30_000 })).tags;
});
export const listImageTags = (name: string): Promise<ImageTag[]> => tagsCache.get(name);

export type ImageConfig = OpResult<'docker.image.config'>;
/** Registry config of an image, cached: anonymous registry reads are rate-limited. */
const configCache = new Cached(
	'docker.image-config',
	['docker'],
	30 * 60_000,
	async (image: string) => {
		return engine.call('docker.image.config', { image }, { timeoutMs: 45_000 });
	}
);
export const imageConfig = (image: string): Promise<ImageConfig> => configCache.get(image);

export async function searchImages(term: string): Promise<ImageHit[]> {
	return (await engine.call('docker.image.search', { term, limit: 15 }, { timeoutMs: 30_000 }))
		.images;
}

export async function removeNetwork(name: string): Promise<void> {
	await engine.call('docker.network.remove', { name }, { timeoutMs: 60_000 });
}

export async function removeVolume(name: string): Promise<void> {
	await engine.call('docker.volume.remove', { name }, { timeoutMs: 120_000 });
}

/** Build cache no build is using: what cleaning it up would free. */
export async function buildCacheUsage(): Promise<{ count: number; bytes: number }> {
	return engine.call('docker.buildCache', {}, { timeoutMs: 130_000 });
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
	const r = await engine.call(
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
	a: AgentLike = engine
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
			await engine.call('docker.network.ensure', { name: 'atc' }, { timeoutMs: 60_000 });
			emit(`Pulling ${input.image}`);
			let last = '';
			await engine.call(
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
			emit(`Pulling ${input.image}`);
			await engine.call(
				'docker.image.pull',
				{ image: input.image },
				{ timeoutMs: 30 * 60_000, signal }
			);
			// the image is here: from now on the container is being replaced
			noStopFromHere(signal);
			const { state, mounts } = await engine.call(
				'docker.container.inspect',
				{ id: current.id },
				{ timeoutMs: 20_000 }
			);
			const r = await swapContainer(
				engine,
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

export function pullImage(image: string): Job {
	return startJob(
		`${DOCKER_PULL_JOB}:${image}`,
		async (emit, signal) => {
			let last = '';
			return engine.call(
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
