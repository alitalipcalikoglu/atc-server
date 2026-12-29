// Docker as the panel sees it: status, containers, logs, images/volumes and the install job, all
// through the agent (docker-fake.ts stands in for it in the browser tests).
import { stripVTControlCharacters } from 'node:util';
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { errMessage } from '#lib/shared/error-message.js';
import { swapContainer } from '#lib/server/docker/container-swap.js';
import { Cached } from '#lib/server/platform/cache.js';
import { agentHooks } from '#lib/server/agent/hooks.js';
import { liveHooks } from '#lib/server/platform/live.js';
import { followOp, type FollowEnd } from '#lib/server/agent/stream.js';
import { noStopFromHere, startJob, type Job } from '#lib/server/platform/jobs.js';
import type { Pruned } from '#lib/docker.js';
import type { DockerContainer, OpName, OpParams, OpResult } from '#lib/shared/agent/ops.js';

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

/** The agent; in the browser tests a stand-in with an engine in memory, held to the same answers. */

// ---- status / install --------------------------------------------------------------------------
export async function dockerStatus(): Promise<DockerStatus> {
	return agent.call('docker.status', {}, { timeoutMs: 20_000 });
}

export function installDocker(): Job {
	return startJob(
		DOCKER_INSTALL_JOB,
		async (emit) => {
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
	return (
		await agent.call(
			'docker.containers',
			{ all, managed: false, ...(images ? {} : { images: false }) },
			{ timeoutMs: 20_000 }
		)
	).containers;
}

/** Operations that change no container and no network; every other `docker.*` one may. */
const READS: ReadonlySet<string> = new Set<OpName>([
	'docker.status',
	'docker.containers',
	'docker.container.inspect',
	'docker.images',
	'docker.image.updates',
	'docker.image.tags',
	'docker.image.config',
	'docker.image.search',
	'docker.volumes',
	'docker.networks',
	'docker.registry.check',
	'docker.logs',
	'docker.logs.follow',
	'docker.stats',
	'docker.compose.review'
]);
/**
 * The lists the pages show, read once for everyone who asks within a few seconds: each read asks
 * the engine about every container, and twenty pages opened at once waited for each other.
 * What decides or changes something asks for the list itself (`listContainers`).
 */
const shownList = new Cached('docker.list', ['docker', 'container'], 3000, () =>
	listContainers(true)
);
const shownNets = new Cached('docker.nets', ['docker'], 3000, () => listNetworks());
export const shownContainers = (): Promise<DockerContainer[]> => shownList.get();
export const shownNetworks = (): Promise<DockerNetwork[]> => shownNets.get();
/** A container was changed: by the panel, or by itself (the engine's event). */
function forgetShown(): void {
	shownList.invalidate();
	shownNets.invalidate();
}
agentHooks.done.push((op) => {
	if (op.startsWith('docker.') && !READS.has(op)) forgetShown();
});
liveHooks.heard.push((e) => {
	if (e.type === 'container') forgetShown();
});

export async function inspectContainer(id: string): Promise<ContainerDetail> {
	return agent.call('docker.container.inspect', { id }, { timeoutMs: 20_000 });
}

export async function containerAction(id: string, action: ContainerAction): Promise<void> {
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
	const { lines } = await agent.call('docker.logs', { id, tail }, { timeoutMs: 60_000 });
	return lines.map((l) => ({ ...l, line: stripVTControlCharacters(l.line) }));
}

export function followContainerLogs(
	id: string,
	onLine: (l: LogLine) => void,
	onEnd?: (end: FollowEnd) => void
): () => void {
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
/** `shared`: with what each has in common with others. */
export async function listImages(shared = false): Promise<DockerImage[]> {
	const params = shared ? { shared } : {};
	return (await agent.call('docker.images', params, { timeoutMs: 60_000 })).images;
}

export async function listVolumes(): Promise<DockerVolume[]> {
	return (await agent.call('docker.volumes', {}, { timeoutMs: 60_000 })).volumes;
}

export async function removeImage(id: string): Promise<void> {
	await agent.call('docker.image.remove', { id }, { timeoutMs: 120_000 });
}

export async function createVolume(name: string): Promise<void> {
	await agent.call('docker.volume.create', { name }, { timeoutMs: 60_000 });
}

export async function listNetworks(): Promise<DockerNetwork[]> {
	return (await agent.call('docker.networks', { containers: true }, { timeoutMs: 60_000 }))
		.networks;
}
/** Only the network names (for pickers): no inspect per network. */
export async function networkNames(): Promise<string[]> {
	return (
		await agent.call('docker.networks', { containers: false }, { timeoutMs: 60_000 })
	).networks.map((n) => n.name);
}

export async function createNetwork(name: string, internal: boolean): Promise<void> {
	await agent.call('docker.network.create', { name, internal }, { timeoutMs: 60_000 });
}

export async function updateNetwork(
	name: string,
	internal: boolean,
	newName: string = name
): Promise<void> {
	await agent.call(
		'docker.network.update',
		{ name, internal, ...(newName !== name ? { newName } : {}) },
		{ timeoutMs: 60_000 }
	);
}

export type ImageHit = OpResult<'docker.image.search'>['images'][number];
export type ImageTag = OpResult<'docker.image.tags'>['tags'][number];

/** Docker Hub tags of a repository, newest first; cached for ten minutes per repository. */
const tagsCache = new Cached('docker.tags', ['docker'], 10 * 60_000, async (name: string) => {
	return (await agent.call('docker.image.tags', { name, limit: 50 }, { timeoutMs: 30_000 })).tags;
});
export const listImageTags = (name: string): Promise<ImageTag[]> => tagsCache.get(name);

export type ImageConfig = OpResult<'docker.image.config'>;
/** Registry config of an image, cached: anonymous registry reads are rate-limited. */
const configCache = new Cached(
	'docker.image-config',
	['docker'],
	30 * 60_000,
	async (image: string) => {
		return agent.call('docker.image.config', { image }, { timeoutMs: 45_000 });
	}
);
export const imageConfig = (image: string): Promise<ImageConfig> => configCache.get(image);

export async function searchImages(term: string): Promise<ImageHit[]> {
	return (await agent.call('docker.image.search', { term, limit: 15 }, { timeoutMs: 30_000 }))
		.images;
}

export async function removeNetwork(name: string): Promise<void> {
	await agent.call('docker.network.remove', { name }, { timeoutMs: 60_000 });
}

export async function removeVolume(name: string): Promise<void> {
	await agent.call('docker.volume.remove', { name }, { timeoutMs: 120_000 });
}

/** Build cache no build is using: what cleaning it up would free. */
export async function buildCacheUsage(): Promise<{ count: number; bytes: number }> {
	return agent.call('docker.buildCache', {}, { timeoutMs: 130_000 });
}

/** `take`: what the owner was shown (`pruneTakes`); nothing else goes, but for the build cache. */
export type PruneTakes = Record<'containers' | 'images' | 'unusedImages' | 'volumes', string[]>;
export async function prune(what: PruneWhat | 'all', take: PruneTakes): Promise<Pruned> {
	if (what === 'all') {
		// stopped containers first, so that their images count as unused; the images with a tag no
		// container uses go as well, then the untagged ones that are left
		const parts: Pruned[] = [];
		const steps = ['containers', 'unusedImages', 'images', 'buildCache', 'volumes'] as const;
		// one step that fails hides neither what the ones before it deleted nor holds up the rest
		for (const kind of steps)
			parts.push(
				await prune(kind, take).catch((e: unknown) => ({
					reclaimedBytes: 0,
					deleted: 0,
					kept: 0,
					failed: [{ kind, reason: errMessage(e) }]
				}))
			);
		const sum = (of: 'reclaimedBytes' | 'deleted' | 'kept') => parts.reduce((n, p) => n + p[of], 0);
		return {
			reclaimedBytes: sum('reclaimedBytes'),
			deleted: sum('deleted'),
			kept: sum('kept'),
			failed: parts.flatMap((p) => p.failed)
		};
	}
	const params = what === 'buildCache' ? { what } : { what, names: take[what] };
	const r = await agent.call('docker.prune', params, {
		timeoutMs: 600_000
	});
	return {
		reclaimedBytes: r.reclaimedBytes,
		deleted: r.deleted,
		kept: r.kept ?? 0,
		failed: r.failed ?? []
	};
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
	a: AgentLike = agent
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

export function pullImage(image: string): Job {
	return startJob(
		`${DOCKER_PULL_JOB}:${image}`,
		async (emit, signal) => {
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
