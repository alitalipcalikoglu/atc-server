// CPU and memory of every running Docker container over time, stored through the shared usage
// history (usage.ts) under the container's name: a container recreated by an update or a compose
// redeploy keeps its history.
import { getDb, type Db } from '#lib/server/db/index.js';
import { containerStats, dockerStatus, listContainers } from '#lib/server/docker.js';
import { storeSamples, type Sample } from '#lib/server/usage.js';

/** Samples the running containers (none while Docker is not installed or not running). */
export async function sampleContainers(db: Db = getDb(), now = new Date()): Promise<number> {
	const status = await dockerStatus();
	if (!status.running || status.containers.running === 0) return 0;
	const [containers, stats] = await Promise.all([listContainers(false), containerStats()]);
	const names = new Map(containers.map((c) => [c.id, c.name]));
	const samples: Sample[] = [];
	for (const s of stats) {
		const name = names.get(s.id);
		if (name) samples.push({ target: name, cpuPct: s.cpuPct, memBytes: s.memoryBytes });
	}
	storeSamples('container', samples, now, db);
	return samples.length;
}
