// CPU and memory of every running Docker container over time, stored through the shared usage
// history (usage.ts) under the container's name: a container recreated by an update or a compose
// redeploy keeps its history.
import { fake } from '#lib/server/fake.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import {
	containerStats,
	dockerStatus,
	inspectContainer,
	listContainers
} from '#lib/server/docker/docker.js';
import { evaluateContainerCrashes, evaluateContainerHealth } from '#lib/server/notify/crashes.js';
import { storeSamples, type Sample } from '#lib/server/host/usage.js';
import type { DockerContainer } from '#lib/shared/agent/ops.js';

/** Samples the running containers (none while Docker is not installed or not running). */
export async function sampleContainers(
	db: Db = getDb(),
	now = new Date(),
	list: () => Promise<DockerContainer[] | null> = listed
): Promise<number> {
	// the stopped ones too: one that ended by itself is told
	const containers = await list();
	if (!containers) return 0;
	if (!fake())
		await evaluateContainerCrashes(
			containers,
			(name) =>
				inspectContainer(name).then(
					(c) => c.oomKilled === true,
					() => false
				),
			{ db, now: () => now }
		);
	if (!fake()) evaluateContainerHealth(containers, { db, now: () => now });
	if (!containers.some((c) => c.state === 'running')) return 0;
	const stats = await containerStats();
	const names = new Map(containers.map((c) => [c.id, c.name]));
	const samples: Sample[] = [];
	for (const s of stats) {
		const name = names.get(s.id);
		if (name) samples.push({ target: name, cpuPct: s.cpuPct, memBytes: s.memoryBytes });
	}
	storeSamples('container', samples, now, db);
	return samples.length;
}

/**
 * The containers, or null while Docker is not installed or does not answer. The list itself says
 * whether Docker runs: its status was asked first, every minute, and that is the engine's `/info`,
 * for which dockerd starts its runtime and its init with `--version` each time (audit 2026-12-23).
 */
async function listed(): Promise<DockerContainer[] | null> {
	// the stand-in of the tests has no engine to refuse
	if (fake()) return (await dockerStatus()).running ? listContainers() : null;
	return listContainers().catch(() => null);
}
