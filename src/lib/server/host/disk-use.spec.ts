import { expect, it, vi } from 'vitest';
import { DISK_PAGES } from '#lib/disk-use.js';

vi.mock('#lib/server/backup/backup-repos.js', () => ({ listRepos: () => [] }));
const { diskParts } = await import('./disk-use.js');
const { config } = await import('#lib/server/config.js');

// audit 2026-12-23: the releases of the panel, the Node versions, the copies an update keeps and
// the repository copies were measured by nothing and all shown as "system and other files"
it('measures what the panel itself keeps on the disk, each with a page to go to', () => {
	const all = Object.values(diskParts()).flat();
	for (const dir of [
		'/opt/atc-server',
		'/var/backups/atc-server',
		config.DATA_DIR,
		'/var/cache/atc-server',
		'/srv/atc-git'
	])
		expect(all, dir).toContain(dir);
	expect(Object.keys(DISK_PAGES).sort()).toEqual(Object.keys(diskParts()).sort());
	// no folder twice: it would count for two parts
	expect(new Set(all).size).toBe(all.length);
});
