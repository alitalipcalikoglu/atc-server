// What the Docker pages show: engine data shaped into plain summaries (stats joined, managed
// database containers recognised, image/volume usage resolved) and the impact of a prune.
import {
	containerStats,
	dockerStatus,
	listContainers,
	listImages,
	listVolumes,
	type DockerStatus
} from '#lib/server/docker.js';
import {
	imageInUse,
	imageName,
	type ContainerSummary,
	type ImageSummary,
	type PruneImpact,
	type VolumeSummary
} from '#lib/docker.js';
import type { DockerContainer } from '#lib/shared/agent/ops.js';

export type { DockerStatus };

export function summarizeContainer(
	c: DockerContainer,
	stats?: { cpuPct: number; memoryBytes: number }
): ContainerSummary {
	return {
		id: c.id,
		name: c.name,
		image: c.image,
		state: c.state,
		status: c.status,
		managed: c.managed,
		databaseId: c.labels['atc.database'] ?? null,
		ports: c.ports,
		stats: stats ? { cpuPct: stats.cpuPct, memoryBytes: stats.memoryBytes } : null
	};
}

export async function containerSummaries(): Promise<ContainerSummary[]> {
	const list = await listContainers(true);
	// stats are a nicety: a failed query leaves the columns empty
	const stats = await containerStats(
		list.filter((c) => c.state === 'running').map((c) => c.id)
	).catch(() => []);
	const byId = new Map(stats.map((s) => [s.id, s]));
	return list.map((c) => summarizeContainer(c, byId.get(c.id) ?? byId.get(c.id.slice(0, 12))));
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

/** What each prune would remove right now; shown in the confirm so the impact is concrete. */
export async function pruneImpact(): Promise<PruneImpact> {
	const [images, containers, volumes] = await Promise.all([
		listImages(),
		listContainers(true),
		listVolumes()
	]);
	const dangling = images.filter((i) => i.dangling);
	const stopped = containers.filter((c) => c.state !== 'running' && c.state !== 'restarting');
	return {
		images: { count: dangling.length, bytes: dangling.reduce((n, i) => n + i.size, 0) },
		containers: { count: stopped.length, managed: stopped.filter((c) => c.managed).length },
		volumes: { count: volumes.filter((v) => !v.inUse).length }
	};
}

export { dockerStatus };
