// What takes the server's main disk: the parts the panel knows a page for, measured when somebody
// asks (a walk over them takes seconds to minutes), kept for ten minutes.
import { agent } from '#lib/server/agent/client.js';
import { RESTORE_DIR } from '#lib/server/backups.js';
import { listRepos } from '#lib/server/backup-repos.js';
import { Cached } from '#lib/server/cache.js';
import { DUMPS_DIR } from '#lib/server/databases.js';
import { rootDisk } from '#lib/server/monitor.js';
import { SITES_DIR } from '#lib/server/sites.js';
import { STACKS_DIR } from '#lib/server/stacks.js';
import { reserveOf } from '#lib/shared/disk-room.js';
import { APPS_DIR } from '#lib/shared/paths.js';
import type { DiskPart, DiskUse } from '#lib/disk-use.js';

const parts = (): Record<DiskPart, string[]> => ({
	// and Docker's own folder, which the agent asks Docker for
	docker: ['/var/lib/containerd'],
	backups: listRepos().flatMap(({ spec }) => (spec.kind === 'local' ? [spec.path] : [])),
	restores: [RESTORE_DIR()],
	dumps: [DUMPS_DIR()],
	apps: [APPS_DIR],
	sites: [SITES_DIR],
	stacks: [STACKS_DIR()],
	logs: ['/var/log'],
	// of restic, and what waits to be uploaded to the remote disks
	caches: ['/var/cache/atc-server']
});

const cache = new Cached('disk-use', ['home'], 10 * 60_000, async () => {
	const r = await agent.call(
		'disk.parts',
		{ parts: parts(), docker: 'docker' satisfies DiskPart },
		{ timeoutMs: 600_000 }
	);
	return Object.entries(r.parts).map(([part, bytes]) => ({
		part: part as DiskPart,
		bytes,
		incomplete: r.incomplete.includes(part)
	}));
});

export async function diskUse(): Promise<DiskUse> {
	const [measured, disk] = await Promise.all([cache.get(), rootDisk()]);
	const used = disk.total - disk.free;
	const known = measured.reduce((sum, p) => sum + (p.bytes ?? 0), 0);
	return {
		used,
		total: disk.total,
		reserve: reserveOf(disk.total),
		low: disk.free < reserveOf(disk.total),
		parts: measured
			.filter((p) => p.bytes !== 0 || p.incomplete)
			.sort((a, b) => (b.bytes ?? Infinity) - (a.bytes ?? Infinity)),
		other: Math.max(0, used - known)
	};
}
