// What takes the server's main disk: the parts the panel knows a page for, measured when somebody
// asks (a walk over them takes seconds to minutes), kept for ten minutes.
import { agent } from '#lib/server/agent/client.js';
import { RESTORE_DIR } from '#lib/server/backup/backup-selection.js';
import { listRepos } from '#lib/server/backup/backup-repos.js';
import { Cached } from '#lib/server/platform/cache.js';
import { config } from '#lib/server/config.js';
import { DUMPS_DIR } from '#lib/server/databases/dumps.js';
import { MIRRORS_DIR } from '#lib/server/git/git-access.js';
import { PROGRAM_DIR } from '#lib/shared/paths.js';
import { rootDisk } from '#lib/server/host/monitor.js';
import { SITES_DIR } from '#lib/server/sites/sites.js';
import { STACKS_DIR } from '#lib/server/docker/stacks.js';
import { reserveOf } from '#lib/shared/disk-room.js';
import { APPS_DIR } from '#lib/shared/paths.js';
import type { DiskPart, DiskUse } from '#lib/disk-use.js';

/** The folders of each part. Audit 2026-12-23: what the panel itself keeps was all in "other". */
export const diskParts = (): Record<DiskPart, string[]> => ({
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
	caches: ['/var/cache/atc-server'],
	// the releases of the panel with the Node versions of the apps, the copies an update keeps, and
	// the panel's own data: its database, and the one an update that was taken back set aside
	// (`panel.db.failed-*`), which was counted nowhere
	panel: [PROGRAM_DIR, '/var/backups/atc-server', config.DATA_DIR],
	// copies of the repositories of connected accounts, which deploys clone from
	mirrors: [MIRRORS_DIR]
});

const cache = new Cached('disk-use', ['home'], 10 * 60_000, async () => {
	const r = await agent.call(
		'disk.parts',
		{ parts: diskParts(), docker: 'docker' satisfies DiskPart },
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
	const { used } = disk;
	const known = measured.reduce((sum, p) => sum + (p.bytes ?? 0), 0);
	return {
		used,
		total: disk.total,
		free: disk.free,
		reserve: reserveOf(disk.total),
		low: disk.free < reserveOf(disk.total),
		parts: measured
			.filter((p) => p.bytes !== 0 || p.incomplete)
			.sort((a, b) => (b.bytes ?? Infinity) - (a.bytes ?? Infinity)),
		other: Math.max(0, used - known)
	};
}
