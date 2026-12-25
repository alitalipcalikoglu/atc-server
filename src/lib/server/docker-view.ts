// What the Docker pages show: engine data shaped into plain summaries (stats joined, managed
// database containers recognised, image/volume usage resolved) and the impact of a prune.
import {
	containerStats,
	dockerStatus,
	listContainers,
	listImages,
	listNetworks,
	buildCacheUsage,
	listVolumes,
	type DockerStatus
} from '#lib/server/docker.js';
import {
	composeServices,
	getStack,
	groupByProject,
	listStacks,
	readCompose,
	type StackRow
} from '#lib/server/stacks.js';
import { linkedSites, siteTarget } from '#lib/server/container-sites.js';
import { listSites, type SiteRow } from '#lib/server/sites.js';
import { Cached } from '#lib/server/cache.js';
import { mapLimit } from '#lib/shared/limit.js';
import {
	imageInUse,
	imageName,
	type ContainerSummary,
	type ImageSummary,
	type NetworkSummary,
	type PruneImpact,
	type StackSummary,
	type VolumeSummary
} from '#lib/docker.js';
import type { DockerContainer } from '#lib/shared/agent/ops.js';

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
	const list = await listContainers(true);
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
	const [images, containers] = await Promise.all([listImages(), listContainers(true)]);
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
	return (await listNetworks()).map((n) => ({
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
	const grouped = groupByProject(await listContainers(true).catch(() => []));
	return mapLimit(rows, COMPOSE_READS, async (row) => {
		const compose = await stackCompose(row).catch(() => '');
		return {
			name: row.name,
			updatedAt: row.updatedAt,
			services: composeServices(compose),
			containers: (grouped.get(row.name) ?? []).map((c) => summarizeContainer(c, sites))
		};
	});
}

/** What each prune would remove right now; shown in the confirm so the impact is concrete. */
export async function pruneImpact(): Promise<PruneImpact> {
	const [images, containers, volumes, buildCache] = await Promise.all([
		listImages(),
		listContainers(true),
		listVolumes(),
		// an engine too old to tell, or one that takes long: the cleanup is still offered
		buildCacheUsage().catch(() => ({ count: 0, bytes: 0 }))
	]);
	const dangling = images.filter((i) => i.dangling);
	const unused = images.filter((i) => !imageInUse(i, containers));
	const stopped = containers.filter((c) => c.state !== 'running' && c.state !== 'restarting');
	return {
		images: { count: dangling.length, bytes: dangling.reduce((n, i) => n + i.size, 0) },
		unusedImages: { count: unused.length, bytes: unused.reduce((n, i) => n + i.size, 0) },
		buildCache,
		containers: { count: stopped.filter((c) => !c.labels['atc.database']).length },
		volumes: { count: volumes.filter((v) => !v.inUse).length }
	};
}

export { dockerStatus };
