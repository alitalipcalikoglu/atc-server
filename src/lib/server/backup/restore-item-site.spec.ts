// A site put back, taken back and finished after a cut.
import {
	disk,
	world,
	real,
	put,
	read,
	call,
	ROOT,
	db,
	saved,
	siteRow,
	deployRow,
	outcome,
	panelStartsAgain,
	ok,
	place,
	leftovers,
	OTHER_KEY
} from './restore-item-testing.js';
import { existsSync, rmSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listRuns } from '#lib/server/backup/backup-runs.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { endInterruptedRestore } from './restore-journal.js';
import { notificationEvent, deploy, site } from '#lib/server/db/schema.js';
import { resetJobs } from '#lib/server/platform/jobs.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import { eq } from 'drizzle-orm';
import { getSite } from '#lib/server/sites/sites.js';
import { siteBuild } from '#lib/server/sites/site-build.js';
import { encryptSecret } from '#lib/server/crypto.js';
import * as m from '#lib/paraglide/messages.js';
import { rowHashes } from '#lib/server/backup/undo-merge.js';

describe('a site', () => {
	const release = '/srv/sites/home/releases/1';
	beforeEach(() => {
		saved.insert(site).values(siteRow()).run();
		saved
			.insert(deploy)
			.values(deployRow('site', 'home', release, null))
			.run();
	});

	it('takes the place of the current one, files, record and release', async () => {
		put(`${ROOT}${release}/index.html`, 'from the backup');
		db.insert(site)
			.values(siteRow({ domains: '["new.test"]', spa: true }))
			.run();
		put('/srv/sites/home/releases/2/index.html', 'current');
		await place('site', 'home');
		expect(read(`${release}/index.html`)).toBe('from the backup');
		expect(existsSync(real('/srv/sites/home/releases/2'))).toBe(false);
		expect(getSite('home', db)).toMatchObject({ domains: '["home.test"]', spa: false });
		expect(db.select().from(deploy).all()).toMatchObject([{ releaseDir: release }]);
		// the opened backup itself stays as it was
		expect(read(`${ROOT}${release}/index.html`)).toBe('from the backup');
		expect(leftovers('/srv/sites/home')).toEqual([]);
		expect(listRuns(1, db)[0]).toMatchObject({ kind: 'place:site:home', status: 'ok' });
	});

	// regression: the build settings are encrypted as a whole, and came back with the key of the other
	// server: the deploy tab could not be opened and no deploy ran
	it('brings its build settings with the key of this server', async () => {
		put(`${ROOT}${release}/index.html`, 'from the backup');
		const build = { command: 'npm run build', env: { TOKEN: 'x' } };
		saved
			.update(site)
			.set({ build: encryptSecret(JSON.stringify(build), OTHER_KEY) })
			.run();
		await place('site', 'home');
		expect(siteBuild(getSite('home', db)!)).toMatchObject(build);
	});

	// regression: what the record named was given to root as it was: a folder of the system was set
	// aside for the one of the backup, and the web server published the folder of its own keys
	it.each([
		['the folder that is served', '/var/lib/caddy', {}],
		['the release', null, { releaseDir: '/var/lib/caddy' }],
		['a release above its folder', null, { releaseDir: '/srv/sites/home/releases/..' }],
		['the folder of the release', null, { rootDir: '../../../../../var/lib/caddy' }]
	])('is refused when its record names another place: %s', async (_, root, deployed) => {
		put(`${ROOT}${release}/index.html`, 'from the backup');
		if (root) saved.update(site).set({ root }).run();
		saved
			.update(deploy)
			.set({ ref: null, ...deployed })
			.run();
		await expect(place('site', 'home')).rejects.toThrow(m.restore_error_other_place());
		expect(getSite('home', db)).toBeUndefined();
	});

	// regression: the steps that take a restore back were in memory only; a panel that ended in the
	// middle left the site's folder set aside under another name, and the site gone
	// regression: a folder was removed by its path alone: what stood there by then (the old one, back in
	// its place) went with it; the work folder went while old data still waited in it
	it('removes only what the restore made, and nothing while old data waits', async () => {
		put('/srv/sites/home/releases/2/index.html', 'the old one, back in its place');
		put('/var/lib/docker/atc-restore-1/before/shop_data/file', 'old data');
		setSetting(
			'restore_journal',
			{
				item: 'site',
				startedAt: '2026-12-01T00:00:00.000Z',
				steps: [
					{
						label: 'temporary files',
						op: 'remove',
						path: '/var/lib/docker/atc-restore-1',
						keepWhile: ['/var/lib/docker/atc-restore-1/before/shop_data']
					},
					{ label: 'remove copy', op: 'remove', path: '/srv/sites/home/releases/2', id: '1:1' }
				]
			},
			db
		);
		const back = await endInterruptedRestore({ db, agent: { call } as AgentLike });
		expect(back?.failed[0]).toContain('/srv/sites/home/releases/2');
		expect(read('/srv/sites/home/releases/2/index.html')).toBe('the old one, back in its place');
		expect(read('/var/lib/docker/atc-restore-1/before/shop_data/file')).toBe('old data');
		// the work folder waits while the old data is in it
		const steps = getSetting('restore_journal', db)!.steps;
		setSetting('restore_journal', { ...getSetting('restore_journal', db)!, steps: [steps[0]] }, db);
		expect(
			(await endInterruptedRestore({ db, agent: { call } as AgentLike }))?.failed[0]
		).toContain('atc-restore-1/before/shop_data');
		// once the old data is gone from there, it may go
		rmSync(real('/var/lib/docker/atc-restore-1/before'), { recursive: true });
		expect(await endInterruptedRestore({ db, agent: { call } as AgentLike })).toMatchObject({
			failed: []
		});
		expect(existsSync(real('/var/lib/docker/atc-restore-1'))).toBe(false);
	});

	// regression: the release records came back, then the panel ended before the step was written down
	// as done; the next start took the ones that came back for the restore's and deleted them
	it('brings release records back once, even when the end of the step is not on the disk', async () => {
		db.insert(deploy)
			.values([
				deployRow('site', 'home.before-x', '/srv/sites/home/releases/1', 'old111'),
				deployRow('site', 'home', release, 'restored')
			])
			.run();
		setSetting(
			'restore_journal',
			{
				item: 'site',
				startedAt: '2026-12-01T00:00:00.000Z',
				steps: [
					{ label: 'releases', op: 'deploys', kind: 'site', id: 'home', aside: 'home.before-x' }
				]
			},
			db
		);
		const commits = () =>
			db
				.select({ commit: deploy.commit })
				.from(deploy)
				.where(eq(deploy.targetId, 'home'))
				.all()
				.map((r) => r.commit);
		disk.refuse = () => new Error('I/O error');
		try {
			await expect(endInterruptedRestore({ db, agent: { call } as AgentLike })).rejects.toThrow(
				'I/O error'
			);
		} finally {
			disk.refuse = null;
		}
		expect(commits()).toEqual(['old111']);
		// the next start finds the step done with the records it wrote
		expect(getSetting('restore_journal', db)?.steps[0].done).toBe(true);
		await endInterruptedRestore({ db, agent: { call } as AgentLike });
		expect(commits()).toEqual(['old111']);
	});

	// regression: taking a restore back wrote the old values over a record another admin changed since
	it('keeps what was changed in a record after the restore wrote it', async () => {
		db.insert(site)
			.values(siteRow({ name: 'Restored', domains: '["new.test"]' }))
			.run();
		const before = { ...getSite('home', db)!, name: 'Before', domains: '["old.test"]' };
		const wrote = getSite('home', db)!;
		// another admin gives it a new name meanwhile
		db.update(site).set({ name: 'Renamed' }).where(eq(site.id, 'home')).run();
		setSetting(
			'restore_journal',
			{
				item: 'site',
				startedAt: '2026-12-01T00:00:00.000Z',
				steps: [
					{
						label: 'record',
						op: 'row',
						table: 'site',
						id: 'home',
						before,
						wrote: rowHashes(wrote)
					}
				]
			},
			db
		);
		await endInterruptedRestore({ db, agent: { call } as AgentLike });
		expect(getSite('home', db)).toMatchObject({ name: 'Renamed', domains: '["old.test"]' });
	});

	// regression: a record the restore added was deleted when taken back, even after an admin edited it
	it('keeps a record the restore added when it was edited since, and lets go of one that was not', async () => {
		db.insert(site)
			.values(siteRow({ name: 'Restored', domains: '["new.test"]' }))
			.run();
		const wrote = rowHashes(getSite('home', db)!);
		const journal = () =>
			setSetting(
				'restore_journal',
				{
					item: 'site',
					startedAt: '2026-12-01T00:00:00.000Z',
					steps: [{ label: 'record', op: 'row', table: 'site', id: 'home', before: null, wrote }]
				},
				db
			);
		db.update(site).set({ name: 'Renamed' }).where(eq(site.id, 'home')).run();
		journal();
		await endInterruptedRestore({ db, agent: { call } as AgentLike });
		expect(getSite('home', db)?.name).toBe('Renamed');
		db.update(site).set({ name: 'Restored' }).where(eq(site.id, 'home')).run();
		journal();
		await endInterruptedRestore({ db, agent: { call } as AgentLike });
		expect(getSite('home', db)).toBeUndefined();
	});

	it('is taken back at the next start when the panel ended in the middle', async () => {
		put(`${ROOT}${release}/index.html`, 'from the backup');
		db.insert(site)
			.values(siteRow({ domains: '["new.test"]' }))
			.run();
		put('/srv/sites/home/releases/2/index.html', 'current');
		// the panel ends while the copy is moved in: the current folder is already set aside
		world.hang = (op, p) =>
			op === 'fs.rename' && (p as { from: string }).from.includes('.restoring-');
		void place('site', 'home').catch(() => undefined);
		await vi.waitFor(() => expect(read('/srv/sites/home/releases/2/index.html')).toBeNull());
		world.hang = null;
		panelStartsAgain();
		expect(getSetting('restore_journal', db)?.steps.map((s) => s.op)).toEqual([
			'caddy',
			'remove',
			'rename',
			'remove'
		]);
		const caddy = vi.fn(() => Promise.resolve());
		const back = await endInterruptedRestore({ db, agent: { call } as AgentLike, caddy });
		expect(back).toEqual({ failed: [], look: [] });
		expect(read('/srv/sites/home/releases/2/index.html')).toBe('current');
		expect(leftovers('/srv/sites/home')).toEqual([]);
		expect(getSite('home', db)).toMatchObject({ domains: '["new.test"]' });
		expect(caddy).toHaveBeenCalledOnce();
		expect(getSetting('restore_journal', db)).toBeUndefined();
		expect(
			db
				.select()
				.from(notificationEvent)
				.all()
				.map((e) => e.kind)
		).toEqual(['restore.interrupted']);
		// a second start has nothing left to do
		expect(await endInterruptedRestore({ db, agent: { call } as AgentLike, caddy })).toBeNull();
	});

	/** The panel ended while the copy was moved in: the current folder is set aside. */
	const cutShort = async () => {
		put(`${ROOT}${release}/index.html`, 'from the backup');
		db.insert(site)
			.values(siteRow({ domains: '["new.test"]' }))
			.run();
		put('/srv/sites/home/releases/2/index.html', 'current');
		world.hang = (op, p) =>
			op === 'fs.rename' && (p as { from: string }).from.includes('.restoring-');
		void place('site', 'home').catch(() => undefined);
		await vi.waitFor(() => expect(read('/srv/sites/home/releases/2/index.html')).toBeNull());
		world.hang = null;
		// the panel starts again: the restore that hung is no more
		panelStartsAgain();
		resetJobs();
	};
	const journalDone = () =>
		getSetting('restore_journal', db)?.steps.map((s) => `${s.op}${s.done ? ' done' : ''}`);

	// regression: the steps taken back were not written down one by one; a second start after a cut
	// first one removed the folder again that the first one had just put back, and the copy aside
	// was gone by then
	it('takes back no step twice when the first try stops in the middle', async () => {
		await cutShort();
		const caddy = vi.fn(() => Promise.resolve());
		// the first try stops after the restored folder went, before the old one is back
		world.fail = (op, p) => op === 'fs.rename' && (p as { from: string }).from.includes('.before-');
		const first = await endInterruptedRestore({ db, agent: { call } as AgentLike, caddy });
		expect(first?.failed).toHaveLength(1);
		expect(journalDone()).toEqual(['caddy', 'remove', 'rename', 'remove done']);
		expect(caddy).not.toHaveBeenCalled();
		world.fail = null;
		expect(await endInterruptedRestore({ db, agent: { call } as AgentLike, caddy })).toEqual({
			failed: [],
			look: []
		});
		expect(read('/srv/sites/home/releases/2/index.html')).toBe('current');
		expect(leftovers('/srv/sites/home')).toEqual([]);
		expect(getSetting('restore_journal', db)).toBeUndefined();
		expect(caddy).toHaveBeenCalledOnce();
	});

	// regression: an agent that did not answer at the start counted as "the folder is not there":
	// every step was skipped, the journal deleted and the restore reported as taken back
	it('keeps the journal while the agent does not answer, and a new restore tries it first', async () => {
		await cutShort();
		world.fail = () => true;
		const caddy = vi.fn(() => Promise.resolve());
		const quiet = await endInterruptedRestore({
			db,
			agent: { call } as AgentLike,
			caddy,
			tell: false
		});
		expect(quiet?.failed).toHaveLength(1);
		expect(journalDone()).toEqual(['caddy', 'remove', 'rename', 'remove']);
		expect(db.select().from(notificationEvent).all()).toEqual([]);
		// a new restore cannot start over a journal it cannot take back
		await expect(place('site', 'home')).rejects.toThrow();
		expect(getSetting('restore_journal', db)?.item).toBe('place:site:home');
		world.fail = null;
		// and takes it back first once the agent answers
		await place('site', 'home');
		expect(read(`${release}/index.html`)).toBe('from the backup');
		expect(leftovers('/srv/sites/home')).toEqual([]);
		expect(getSetting('restore_journal', db)).toBeUndefined();
	});

	// regression: the journal was dropped without waiting for the disk, and the folders set aside
	// were removed right after; a power cut brought the journal back, which took the finished
	// restore back with nothing left to put in its place
	it('removes what was set aside only once the end of the journal is written', async () => {
		put(`${ROOT}${release}/index.html`, 'from the backup');
		db.insert(site).values(siteRow()).run();
		put('/srv/sites/home/releases/2/index.html', 'current');
		const journals: unknown[] = [];
		world.seen = (op, p) => {
			if (
				op === 'fs.delete' &&
				(p as { paths: string[] }).paths.some((x) => x.includes('.before-'))
			)
				journals.push(getSetting('restore_journal', db));
		};
		await place('site', 'home');
		expect(journals).toEqual([undefined]);
	});

	// regression: a restore whose end could not be written to the disk still ended as a plain success
	it('ends as not settled when the end of its journal cannot be written', async () => {
		put(`${ROOT}${release}/index.html`, 'from the backup');
		db.insert(site).values(siteRow()).run();
		put('/srv/sites/home/releases/2/index.html', 'current');
		disk.refuse = () =>
			getSetting('restore_journal', db) === undefined ? new Error('I/O error') : null;
		try {
			const lines = await place('site', 'home');
			expect(lines.join('\n')).toContain('I/O error');
		} finally {
			disk.refuse = null;
		}
		const [last] = listRuns(1, db);
		expect(last).toMatchObject({ kind: 'place:site:home', status: 'warning' });
		expect(last.error).toContain('I/O error');
		// what was set aside stays, since the end of the journal is not on the disk
		expect(leftovers('/srv/sites/home')).not.toEqual([]);
	});

	it('does nothing while its domain belongs to another site', async () => {
		put(`${ROOT}${release}/index.html`, 'x');
		db.insert(site)
			.values(siteRow({ id: 'other', name: 'Other' }))
			.run();
		await expect(place('site', 'home')).rejects.toThrow('home.test');
		expect(getSite('home', db)).toBeUndefined();
		expect(existsSync(real('/srv/sites/home'))).toBe(false);
	});

	it('cannot come from an old backup without its files', async () => {
		await expect(place('site', 'home')).rejects.toThrow('1.12.0');
	});

	it('is fetched from Git when the files are missing; a failed fetch changes nothing', async () => {
		const source = JSON.stringify({
			kind: 'git',
			url: 'https://example.com/a.git',
			branch: 'main'
		});
		saved.update(site).set({ source }).run();
		db.insert(site)
			.values(siteRow({ name: 'Current' }))
			.run();
		put('/srv/sites/home/releases/2/index.html', 'current');
		const site_ = vi.fn(() => Promise.resolve(outcome({ status: 'failed', error: 'no route' })));
		await expect(place('site', 'home', { runners: { ...ok, site: site_ } })).rejects.toThrow(
			'no route'
		);
		expect(site_).toHaveBeenCalledOnce();
		expect(read('/srv/sites/home/releases/2/index.html')).toBe('current');
		expect(getSite('home', db)?.name).toBe('Current');
		expect(listRuns(1, db)[0]).toMatchObject({ status: 'failed', error: 'no route' });
	});
});
