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
} from '#lib/server/docker.js';
import { evaluateContainerCrashes } from '#lib/server/notify/crashes.js';
import { storeSamples, type Sample } from '#lib/server/usage.js';

/** Samples the running containers (none while Docker is not installed or not running). */
export async function sampleContainers(db: Db = getDb(), now = new Date()): Promise<number> {
	const status = await dockerStatus();
	if (!status.running) return 0;
	// the stopped ones too: one that ended by itself is told
	const containers = status.containers.total > 0 ? await listContainers() : [];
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
