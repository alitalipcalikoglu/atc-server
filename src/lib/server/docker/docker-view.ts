// What the Docker pages show: engine data shaped into plain summaries (stats joined, managed
// database containers recognised, image/volume usage resolved) and the impact of a prune.
import { createHash } from 'node:crypto';
import {
	containerStats,
	dockerStatus,
	listContainers,
	shownContainers,
	shownNetworks,
	listImages,
	buildCacheUsage,
	listVolumes,
	type DockerImage,
	type DockerStatus,
	type DockerVolume
} from '#lib/server/docker/docker.js';
import {
	composeServices,
	getStack,
	groupByProject,
	isBuilt,
	listStacks,
	readCompose,
	type StackRow
} from '#lib/server/docker/stacks.js';
import { linkedSites, siteTarget } from '#lib/server/sites/container-sites.js';
import { listSites, type SiteRow } from '#lib/server/sites/site-rows.js';
import { Cached } from '#lib/server/platform/cache.js';
import { mapLimit } from '#lib/shared/limit.js';
import {
	imageInUse,
	imageName,
	type ContainerSummary,
	type ImageSummary,
	type NetworkSummary,
	type PruneImpact,
	type PruneVolumes,
	type StackSummary,
	type VolumeSummary
} from '#lib/docker.js';
import { agent } from '#lib/server/agent/client.js';
import type { DockerContainer } from '#lib/shared/agent/ops.js';
import { BUILT_PREFIX } from '#lib/shared/built-image.js';
import { isPanelVolume } from '#lib/shared/compose-risk.js';
import { getDb } from '#lib/server/db/index.js';
import { storeKept } from '#lib/server/db/schema.js';
import { listDatabases } from '#lib/server/databases/rows.js';

export type { DockerStatus };

export function summarizeContainer(
	c: DockerContainer,
	sites: readonly SiteRow[],
	stats?: { cpuPct: number; memoryBytes: number }
): ContainerSummary {
	return {
		id: c.id,
		name: c.name,
		image: c.image,
		state: c.state,
		status: c.status,
		// a container the panel created on request (atc.kind=container) is edited here, not in Databases
		managed: c.managed && c.labels['atc.kind'] !== 'container',
		databaseId: c.labels['atc.database'] ?? null,
		stack: c.composeProject,
		ports: c.ports,
		stats: stats ? { cpuPct: stats.cpuPct, memoryBytes: stats.memoryBytes } : null,
		target: siteTarget(c),
		sites: linkedSites(c, sites),
		imageUpdate: c.imageUpdate,
		own: c.labels['atc.kind'] === 'container'
	};
}

export async function containerSummaries(): Promise<ContainerSummary[]> {
	const list = await shownContainers();
	// stats are a nicety: a failed query leaves the columns empty
	const stats = await containerStats(
		list.filter((c) => c.state === 'running').map((c) => c.id)
	).catch(() => []);
	const byId = new Map(stats.map((s) => [s.id, s]));
	const sites = listSites();
	return list.map((c) =>
		summarizeContainer(c, sites, byId.get(c.id) ?? byId.get(c.id.slice(0, 12)))
	);
}

export async function imageSummaries(): Promise<ImageSummary[]> {
	const [images, containers] = await Promise.all([listImages(), shownContainers()]);
	return images.map((i) => ({
		id: i.id,
		name: imageName(i.tags, i.id),
		size: i.size,
		created: i.created,
		dangling: i.dangling,
		inUse: imageInUse(i, containers)
	}));
}

export async function volumeSummaries(): Promise<VolumeSummary[]> {
	return (await listVolumes()).map((v) => ({
		name: v.name,
		driver: v.driver,
		mountpoint: v.mountpoint,
		inUse: v.inUse
	}));
}

export async function networkSummaries(): Promise<NetworkSummary[]> {
	return (await shownNetworks()).map((n) => ({
		id: n.id,
		name: n.name,
		driver: n.driver,
		subnet: n.subnet,
		internal: n.internal,
		containers: n.containers,
		builtin: n.builtin,
		managed: n.managed
	}));
}

// The compose file is read from disk once per saved version (the key carries `updatedAt`, which
// every save changes), so the list does not read every file again on each load.
const composeCache = new Cached(
	'docker.compose',
	['docker'],
	24 * 60 * 60_000,
	(key: string) => readCompose(getStack(key.slice(0, key.lastIndexOf('@')))),
	500
);
/** Files read at once for the list. The cache refuses loads beyond its limit: asked for all at
 * once, the stacks after the eighth had no services until the next look. */
const COMPOSE_READS = 4;
/** The compose text of a stack as last saved; throws when it cannot be read (GET /api/docker/stacks/:name/compose). */
export const stackCompose = (row: StackRow): Promise<string> =>
	composeCache.get(`${row.name}@${row.updatedAt}`);

/** Stacks with their service names and the containers running under the project. */
export async function stackSummaries(): Promise<StackSummary[]> {
	const rows = listStacks();
	const sites = listSites();
	const all = await shownContainers().catch(() => null);
	const grouped = groupByProject(all ?? []);
	return mapLimit(rows, COMPOSE_READS, async (row) => {
		const built = isBuilt(row.name);
		// the file of a built app names its one service, which has the name of the stack
		const compose = built ? '' : await stackCompose(row).catch(() => '');
		return {
			name: row.name,
			updatedAt: row.updatedAt,
			built,
			services: built ? [row.name] : composeServices(compose),
			read: all !== null,
			containers: (grouped.get(row.name) ?? []).map((c) => summarizeContainer(c, sites))
		};
	});
}
/** One stack of those above, for its own page. */
export async function builtSummary(name: string): Promise<StackSummary> {
	const sites = listSites();
	return {
		name,
		updatedAt: getStack(name).updatedAt,
		built: true,
		read: true,
		services: [name],
		containers: (await shownContainers())
			.filter((c) => c.composeProject === name)
			.map((c) => summarizeContainer(c, sites))
	};
}

/**
 * The unused volumes a clean-up may take, and how many it leaves because they belong to something:
 * a stack of the panel that is stopped, a store app removed with its data kept, a database. All of
 * them count as unused while no container is there, and a clean-up deleted their data for good.
 */
export async function cleanableVolumes(
	known?: readonly DockerVolume[],
	signal?: AbortSignal
): Promise<PruneVolumes> {
	const db = getDb();
	const stacks = listStacks(db);
	const projects = new Set([
		...stacks.map((s) => s.name),
		...db
			.select({ stack: storeKept.stack })
			.from(storeKept)
			.all()
			.map((r) => r.stack)
	]);
	const databases = new Set(listDatabases(db).map((d) => d.volume));
	const unused = (known ?? (await listVolumes())).filter((v) => !v.inUse);
	// a volume made by hand carries no label: the file of the stack names it
	let unread = false;
	const files =
		unused.length === 0
			? []
			: await mapLimit(stacks, COMPOSE_READS, (row) =>
					stackCompose(row).catch(() => {
						unread = true;
						return '';
					})
				);
	const named = new Set(files.flatMap((f) => f.match(/[A-Za-z0-9][A-Za-z0-9_.-]*/g) ?? []));
	const owned = (v: DockerVolume): boolean => {
		const project = v.labels['com.docker.compose.project'];
		if (project ? projects.has(project) : unread && !/^[0-9a-f]{64}$/.test(v.name)) return true;
		return databases.has(v.name) || isPanelVolume(v.name) || named.has(v.name);
	};
	const free = unused.filter((v) => !owned(v));
	const names = await looseVolumes(
		free.map((v) => v.name),
		signal
	);
	return {
		names,
		owned: unused.length - free.length,
		clusters: free.length - names.length,
		stamp: stampOf(names)
	};
}
/**
 * Without those the agent leaves alone, whoever asks: a store without a name, and what could not be
 * read. No answer is no leave to delete: then none may go.
 */
async function looseVolumes(names: string[], signal?: AbortSignal): Promise<string[]> {
	if (!names.length) return [];
	const { volumes } = await agent.call(
		'docker.volumeData',
		{ names },
		{ timeoutMs: 120_000, signal }
	);
	const holds = new Map(volumes.map((v) => [v.name, v.holds]));
	return names.filter((name) => {
		// one it says nothing of was not looked into
		const h = holds.has(name) ? holds.get(name) : 'unknown';
		return h !== 'unknown' && !(h === 'database' && /^[0-9a-f]{64}$/.test(name));
	});
}

const stampOf = (...lists: string[][]): string =>
	createHash('sha256')
		.update(JSON.stringify(lists.map((l) => [...l].sort())))
		.digest('hex')
		.slice(0, 32);

/**
 * What each clean-up would remove right now, but for the volumes (`cleanableVolumes`): shown in the
 * confirm so the impact is concrete. `take`: the same by id.
 */
export async function pruneImpact(): Promise<{
	impact: PruneImpact;
	take: Record<'containers' | 'images' | 'unusedImages' | 'allImages', string[]>;
}> {
	const [images, containers, buildCache] = await Promise.all([
		listImages(true),
		listContainers(true),
		// an engine too old to tell, or one that takes long: the cleanup is still offered
		buildCacheUsage().catch(() => null)
	]);
	const stopped = containers.filter(
		(c) => !['running', 'restarting', 'paused'].includes(c.state) && !c.labels['atc.database']
	);
	const sum = (list: DockerImage[]) => ({
		count: list.length,
		bytes: list.reduce((n, i) => n + i.size, 0),
		own: list.reduce((n, i) => n + i.size - (i.shared ?? 0), 0)
	});
	// the releases of an app built here stay: going back to one needs its image
	const unusedBy = (users: DockerContainer[]) =>
		images.filter(
			(i) => !imageInUse(i, users) && !i.tags.some((tag) => tag.startsWith(BUILT_PREFIX))
		);
	const loose = {
		images: images.filter((i) => i.dangling && !imageInUse(i, containers)),
		unusedImages: unusedBy(containers),
		allImages: unusedBy(containers.filter((c) => !stopped.includes(c)))
	};
	const boxes = stopped.map((c) => c.id);
	const ids = (list: DockerImage[]) => list.map((i) => i.id);
	// with their names: a name given or taken since then makes it another choice
	const named = (list: DockerImage[]) => list.map((i) => [i.id, ...[...i.tags].sort()].join(' '));
	return {
		impact: {
			images: sum(loose.images),
			unusedImages: sum(loose.unusedImages),
			allImages: sum(loose.allImages),
			buildCache,
			containers: { count: boxes.length },
			volumes: null,
			stamps: {
				images: stampOf(named(loose.images)),
				unusedImages: stampOf(named(loose.unusedImages)),
				// what builds left names nothing the owner could know
				buildCache: stampOf([]),
				containers: stampOf(boxes),
				all: stampOf(boxes, named(loose.allImages))
			}
		},
		take: {
			containers: boxes,
			images: ids(loose.images),
			unusedImages: ids(loose.unusedImages),
			allImages: ids(loose.allImages)
		}
	};
}

export { dockerStatus };
