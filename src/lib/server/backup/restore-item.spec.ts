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
import { besideNoBackup } from './backup-gate.js';
import { listRuns } from '#lib/server/backup/backup-runs.js';
import { deploy, site } from '#lib/server/db/schema.js';
import { follow, startAnyJob as startJob } from '#lib/server/platform/jobs.js';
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
			.values(
				siteRow({
					...{ id: 'bare', name: 'Bare', domains: '["bare.test"]' },
					root: '/srv/sites/bare/current'
				})
			)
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
				const of = deps?.for === 'restore' ? deps.scope : undefined;
				asked.push([trigger, of?.name, of?.databases]);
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
			['manual', 'site:home', []],
			['manual', 'site:home', []]
		]);
	});

	// regression: the backup was taken before the restore had its turn: a deploy in between was
	// neither in the backup nor on the server afterwards
	it('replaces nothing that was changed while it was saved, and lets no backup in between', async () => {
		const release = '/srv/sites/home/releases/1';
		put(`${ROOT}${release}/index.html`, 'from the backup');
		saved.insert(site).values(siteRow()).run();
		saved
			.insert(deploy)
			.values(deployRow('site', 'home', release, null))
			.run();
		saved.$client.close();
		db.insert(site).values(siteRow()).run();
		const order: string[] = [];
		const deployed = '2027-01-01T00:00:00.000Z';
		const go = (backUp: typeof runBackup) =>
			follow(
				restoreItem(run, { kind: 'site', id: 'home' }, 'admin', {
					runners: ok,
					saveFirst: true,
					backUp
				}),
				() => undefined
			);
		await expect(
			go(() =>
				startJob('backup.run', () => {
					db.update(site).set({ updatedAt: deployed }).run();
					return Promise.resolve({});
				})
			)
		).rejects.toThrow(/değişiklik yapıldı/);
		expect(getSite('home', db)?.updatedAt).toBe(deployed);

		// another backup asks for its turn while this one is taken, from outside of the restore
		let ask: () => void = () => undefined;
		const asked = new Promise<void>((r) => (ask = r));
		const other = asked.then(() =>
			besideNoBackup(
				() => undefined,
				new AbortController().signal,
				() => Promise.resolve(order.push(`other, site of ${getSite('home', db)?.updatedAt}`))
			)
		);
		await go(() =>
			startJob('backup.run', async () => {
				ask();
				await new Promise((r) => setTimeout(r, 20));
				order.push('saved');
				return {};
			})
		);
		await other;
		expect(order[0]).toBe('saved');
		expect(order).toHaveLength(2);
		expect(order[1]).not.toContain(deployed);
	});
});
