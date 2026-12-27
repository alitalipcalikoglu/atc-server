// Everything of a backup put back at once.
import {
	world,
	put,
	read,
	ROOT,
	db,
	saved,
	run,
	siteRow,
	deployRow,
	ok
} from './restore-item-testing.js';
import { describe, expect, it } from 'vitest';
import { listRuns } from '#lib/server/backup/backup-runs.js';
import { deploy, site } from '#lib/server/db/schema.js';
import { follow, startJob } from '#lib/server/platform/jobs.js';
import type { runBackup } from './backups.js';
import { inOrder, restoreAll, restoreItem, snapshotsOnce } from './restore-item.js';
import { getSite } from '#lib/server/sites/sites.js';

describe('the whole server', () => {
	it('puts what others need first and settings of the server nowhere', () => {
		const items = [
			{ kind: 'panel' as const, id: 'tasks' },
			{ kind: 'site' as const, id: 'a' },
			{ kind: 'panel' as const, id: 'dns' },
			{ kind: 'app' as const, id: 'b' },
			{ kind: 'docker' as const, id: 'c' },
			{ kind: 'panel' as const, id: 'git' },
			{ kind: 'database' as const, id: 'd' },
			{ kind: 'site' as const, id: 'e' }
		];
		expect(inOrder(items).map((i) => i.id)).toEqual([
			'git',
			'd',
			'c',
			'b',
			'a',
			'e',
			'dns',
			'tasks'
		]);
	});

	// regression: a restore of many items listed the repository's snapshots once per item
	it('reads the snapshot list once for all the items', async () => {
		const listed = snapshotsOnce(run, {});
		const first = await listed();
		await listed();
		expect(first.map((s) => s.id)).toContain('files1');
		expect(world.calls.filter((c) => c === 'restic.snapshot-list')).toHaveLength(1);
	});

	it('goes on after an item that fails and names it at the end', async () => {
		const release = '/srv/sites/home/releases/1';
		put(`${ROOT}${release}/index.html`, 'from the backup');
		saved.insert(site).values(siteRow()).run();
		saved
			.insert(deploy)
			.values(deployRow('site', 'home', release, null))
			.run();
		// the files of this one are not in the backup
		saved
			.insert(site)
			.values(siteRow({ id: 'bare', name: 'Bare', domains: '["bare.test"]' }))
			.run();
		saved
			.insert(deploy)
			.values(deployRow('site', 'bare', '/srv/sites/bare/releases/1', null))
			.run();
		saved.$client.close();
		const lines: string[] = [];
		const items = [
			{ kind: 'site' as const, id: 'bare', name: 'Bare' },
			{ kind: 'site' as const, id: 'home', name: 'Home' }
		];
		await expect(
			follow(restoreAll(run, items, 'admin', { runners: ok }), (l) => lines.push(l))
		).rejects.toThrow(/Bare: .*1\.12\.0/);
		expect(read(`${release}/index.html`)).toBe('from the backup');
		expect(getSite('bare', db)).toBeUndefined();
		expect(lines).toContain('== 1/2 Bare');
		expect(lines).toContain('== 2/2 Home');
		expect(
			listRuns(3, db)
				.filter((r) => r.kind.startsWith('place:'))
				.map((r) => [r.kind, r.status])
		).toEqual(
			expect.arrayContaining([
				['place:site:home', 'ok'],
				['place:site:bare', 'failed']
			])
		);
	});

	// regression: what a restore replaced was gone, and only a sentence in the window said so
	it('saves what is there first, and replaces nothing when that fails', async () => {
		const release = '/srv/sites/home/releases/1';
		put(`${ROOT}${release}/index.html`, 'from the backup');
		saved.insert(site).values(siteRow()).run();
		saved
			.insert(deploy)
			.values(deployRow('site', 'home', release, null))
			.run();
		saved.$client.close();
		const asked: unknown[] = [];
		const backUp =
			(fails: boolean): typeof runBackup =>
			(trigger, deps) => {
				asked.push([trigger, deps?.keepAll, deps?.stack]);
				return startJob('backup.run', () =>
					fails ? Promise.reject(new Error('disk full')) : Promise.resolve({})
				);
			};
		const go = (fails: boolean) =>
			follow(
				restoreItem(run, { kind: 'site', id: 'home' }, 'admin', {
					runners: ok,
					saveFirst: true,
					backUp: backUp(fails)
				}),
				() => undefined
			);
		await expect(go(true)).rejects.toThrow('disk full');
		expect(getSite('home', db)).toBeUndefined();
		await go(false);
		expect(getSite('home', db)).toBeDefined();
		expect(asked).toEqual([
			['manual', true, undefined],
			['manual', true, undefined]
		]);
	});
});
