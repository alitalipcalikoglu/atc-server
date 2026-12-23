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
	docker: ['/var/lib/docker', '/var/lib/containerd'],
	// one on a disk of its own takes nothing of this one
	backups: listRepos().flatMap(({ spec }) =>
		spec.kind === 'local' && !spec.mount ? [spec.path] : []
	),
	restores: [RESTORE_DIR()],
	dumps: [DUMPS_DIR()],
	apps: [APPS_DIR],
	sites: [SITES_DIR],
	stacks: [STACKS_DIR()],
	logs: ['/var/log']
});

/** Null: could not be measured. A folder that is not there takes nothing. */
const sizeOf = (path: string): Promise<number | null> =>
	agent.call('fs.du', { path, files: false, onDisk: true }, { timeoutMs: 600_000 }).then(
		(r) => r.bytes,
		(e: { code?: unknown }) => (e.code === 'not_found' ? 0 : null)
	);

const cache = new Cached('disk-use', ['home'], 10 * 60_000, async () =>
	Promise.all(
		Object.entries(parts()).map(async ([part, paths]) => {
			const sizes = await Promise.all(paths.map(sizeOf));
			return {
				part: part as DiskPart,
				bytes: sizes.includes(null) ? null : sizes.reduce<number>((a, b) => a + (b ?? 0), 0)
			};
		})
	)
);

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
			.filter((p) => p.bytes !== 0)
			.sort((a, b) => (b.bytes ?? Infinity) - (a.bytes ?? Infinity)),
		other: Math.max(0, used - known)
	};
}
