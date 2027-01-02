// An app put back with its process, port and tasks.
import {
	world,
	KEY,
	OTHER_KEY,
	real,
	put,
	read,
	call,
	ROOT,
	db,
	saved,
	run,
	NOW,
	siteRow,
	deployRow,
	outcome,
	panelStartsAgain,
	ok,
	place
} from './restore-item-testing.js';
import { existsSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, getApp } from '#lib/server/apps/apps.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { dropPendingRestore, endInterruptedRestore, pendingRestore } from './restore-journal.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { app, deploy, site, task, deployHook } from '#lib/server/db/schema.js';
import { follow } from '#lib/server/platform/jobs.js';
import { restoreItem } from './restore-item.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import * as m from '#lib/paraglide/messages.js';
import { getSite } from '#lib/server/sites/sites.js';

describe('an app', () => {
	const input = (name: string) => ({
		name,
		nodeVersion: null,
		php: null,
		nodeEnv: 'production',
		source: { kind: 'archive' as const },
		rootDir: '',
		startCommand: '',
		staticDir: '',
		script: 'server.js',
		args: [],
		execMode: 'fork' as const,
		instances: 1,
		env: { TOKEN: name },
		recipe: [],
		sharedPaths: [],
		healthPath: null,
		healthTimeoutMs: 1000,
		healthStatuses: '200-399',
		maxMemory: null,
		diskLimitMb: null
	});
	const release = '/srv/apps/shop/releases/1';
	beforeEach(() => {
		createApp(input('shop'), saved);
		saved
			.update(app)
			.set({ currentRelease: release, envEnc: encryptSecret('{"TOKEN":"saved"}', OTHER_KEY) })
			.run();
		saved
			.insert(deploy)
			.values(deployRow('app', 'shop', release, 'abc123'))
			.run();
		saved
			.insert(site)
			.values(siteRow({ kind: 'app', appId: 'shop', root: null }))
			.run();
		put(`${ROOT}${release}/server.js`, 'saved');
	});

	// regression: an account or a folder of the record was taken as it was: the app ran as another one
	// and read its files, or the backup's folder stood in the place of one of the system
	it.each([
		['folder', { dir: '/etc/cron.d' }],
		['account', { user: 'app-other' }],
		['release', { currentRelease: '/srv/apps/other/releases/1' }]
	])('is refused when its record names another %s', async (_, row) => {
		saved.update(app).set(row).run();
		await expect(place('app', 'shop')).rejects.toThrow(m.restore_error_other_place());
		expect(getApp('shop', db)).toBeUndefined();
	});

	it('comes back on a free port with its variables, commit and sites', async () => {
		createApp(input('another'), db);
		const start = vi.fn<(typeof ok)['app']>(() => Promise.resolve(outcome()));
		await place('app', 'shop', { runners: { ...ok, app: start } });
		const row = getApp('shop', db)!;
		expect(row.port).toBe(4001);
		expect(decryptSecret(row.envEnc, KEY)).toBe('{"TOKEN":"saved"}');
		expect(start.mock.calls[0].slice(0, 2)).toMatchObject([
			{ id: 'shop' },
			{ kind: 'restore', releaseDir: release }
		]);
		expect(getSite('home', db)?.appId).toBe('shop');
		expect(db.select().from(deploy).all()).toMatchObject([{ commit: 'abc123' }]);
	});

	// regression: the table of what a backup covers said so, and nothing did it
	it('comes back with its automatic deploy, and without it when the restore is taken back', async () => {
		const hook = {
			id: 'hook-1',
			targetKind: 'app' as const,
			targetId: 'shop',
			secretEnc: encryptSecret('push-secret', OTHER_KEY),
			githubHookId: 42,
			createdAt: NOW
		};
		saved.insert(deployHook).values(hook).run();
		const fails = { ...ok, app: () => Promise.reject(new Error('does not start')) };
		await expect(place('app', 'shop', { runners: fails })).rejects.toThrow('does not start');
		expect(db.select().from(deployHook).all()).toEqual([]);

		await place('app', 'shop', { runners: ok });
		const [row] = db.select().from(deployHook).all();
		expect(row).toMatchObject({ id: 'hook-1', targetId: 'shop', githubHookId: null });
		expect(decryptSecret(row.secretEnc, KEY)).toBe('push-secret');

		// regression: turned off on an app that is there, it stays off
		db.delete(deployHook).run();
		await place('app', 'shop', { runners: ok });
		expect(db.select().from(deployHook).all()).toEqual([]);
	});

	it('is the old one again when the restored one does not start', async () => {
		createApp(input('shop'), db);
		db.update(app).set({ name: 'Current', currentRelease: '/srv/apps/shop/releases/9' }).run();
		db.insert(site)
			.values(siteRow({ kind: 'app', appId: 'shop', root: null }))
			.run();
		put('/srv/apps/shop/releases/9/server.js', 'current');
		const kinds: string[] = [];
		const start = (_row: unknown, o: { kind: string }) => {
			kinds.push(o.kind);
			return Promise.resolve(
				o.kind === 'restore' ? outcome({ status: 'failed', error: 'unhealthy' }) : outcome()
			);
		};
		await expect(place('app', 'shop', { runners: { ...ok, app: start } })).rejects.toThrow(
			'unhealthy'
		);
		expect(kinds).toEqual(['restore', 'rollback']);
		expect(read('/srv/apps/shop/releases/9/server.js')).toBe('current');
		expect(existsSync(real(release))).toBe(false);
		expect(getApp('shop', db)?.name).toBe('Current');
		// its site never lost the link
		expect(getSite('home', db)?.appId).toBe('shop');
	});
	// regression: the limit of the copy stayed in force on an app that has none
	it('has the limits of before again when the restore is taken back', async () => {
		createApp(input('shop'), db);
		db.update(app)
			.set({ egress: null, reach: null, currentRelease: '/srv/apps/shop/releases/9' })
			.run();
		saved.update(app).set({ egress: '[]' }).run();
		const given: number[] = [];
		world.seen = (op, params) => {
			if (op === 'walls.apply') given.push((params as { targets: unknown[] }).targets.length);
		};
		const fails = { ...ok, app: () => Promise.reject(new Error('does not start')) };
		await expect(place('app', 'shop', { runners: fails })).rejects.toThrow('does not start');
		expect(given[0]).toBe(1);
		expect(given.at(-1)).toBe(0);
	});
	// regression: an app that was broken before the restore could not be started again on its
	// old release either; that step failed for ever, and the journal it kept refused every restore
	it('is put back as it was when it never started, and holds no other restore up', async () => {
		createApp(input('shop'), db);
		db.update(app).set({ name: 'Current', currentRelease: '/srv/apps/shop/releases/9' }).run();
		put('/srv/apps/shop/releases/9/server.js', 'current');
		const broken = () => Promise.resolve(outcome({ status: 'failed', error: 'unhealthy' }));
		const lines: string[] = [];
		saved.$client.close();
		await expect(
			follow(
				restoreItem(run, { kind: 'app', id: 'shop' }, 'admin', {
					runners: { ...ok, app: broken }
				}),
				(l) => lines.push(l)
			)
		).rejects.toThrow('unhealthy');
		expect(lines.join('\n')).toContain('Current was put back as it was, but does not start');
		expect(read('/srv/apps/shop/releases/9/server.js')).toBe('current');
		expect(getApp('shop', db)?.name).toBe('Current');
		expect(getSetting('restore_journal', db)).toBeUndefined();
		expect(pendingRestore(db)).toBeNull();
	});

	it('is left alone by the journal once it was deployed again, or when it was stopped before', async () => {
		createApp(input('shop'), db);
		db.update(app).set({ currentRelease: '/srv/apps/shop/releases/10' }).run();
		const started: string[] = [];
		const runners = {
			...ok,
			app: (_row: unknown, o: { kind: string }) => {
				started.push(o.kind);
				return Promise.resolve(outcome());
			}
		};
		const journal = (step: Record<string, unknown>) => {
			panelStartsAgain();
			setSetting(
				'restore_journal',
				{
					item: 'place:app:shop',
					startedAt: '2026-12-01T00:00:00.000Z',
					steps: [{ label: 'start again', op: 'app-start', app: 'shop', ...step }]
				} as never,
				db
			);
		};
		// the admin deployed release 10 since the restore that remembers release 9
		journal({ release: '/srv/apps/shop/releases/9' });
		expect(await endInterruptedRestore({ db, runners })).toEqual({ failed: [], look: [] });
		journal({ release: '/srv/apps/shop/releases/10', stopped: true });
		expect(await endInterruptedRestore({ db, runners })).toEqual({ failed: [], look: [] });
		expect(started).toEqual([]);
		// the one that ran and is on the release of the journal is started, and named when it fails
		journal({ release: '/srv/apps/shop/releases/10' });
		const broken = () => Promise.resolve(outcome({ status: 'failed', error: 'unhealthy' }));
		expect(await endInterruptedRestore({ db, runners: { ...ok, app: broken } })).toEqual({
			failed: [],
			look: ['shop was put back as it was, but does not start: unhealthy']
		});
		expect(getSetting('restore_journal', db)).toBeUndefined();
	});

	it('lets the admin give up on steps that cannot be taken back', async () => {
		put('/srv/x.before-1/f', 'old');
		put('/srv/x/f', 'somebody else');
		panelStartsAgain();
		setSetting(
			'restore_journal',
			{
				item: 'place:site:home',
				startedAt: '2026-12-01T00:00:00.000Z',
				steps: [
					{ label: 'old folder', op: 'rename', from: '/srv/x.before-1', to: '/srv/x' },
					{ label: 'look at it', op: 'note' }
				]
			} as never,
			db
		);
		const r = await endInterruptedRestore({ db, tell: false });
		expect(r?.failed).toHaveLength(1);
		expect(pendingRestore(db)).toEqual({ item: 'place:site:home', steps: ['old folder'] });
		expect(await dropPendingRestore(db)).toEqual({
			item: 'place:site:home',
			steps: ['old folder']
		});
		expect(pendingRestore(db)).toBeNull();
		// nothing was touched: what was set aside is still there for the admin
		expect(read('/srv/x.before-1/f')).toBe('old');
		expect(await endInterruptedRestore({ db })).toBeNull();
	});

	// regression: starting the app again on its old release was only in the restore's memory: after a
	// cut its files came back but nothing ran; its release records were deleted, not set aside
	it('runs the old release again at the next start after a cut, with its release records', async () => {
		createApp(input('shop'), db);
		db.update(app).set({ name: 'Current', currentRelease: '/srv/apps/shop/releases/9' }).run();
		db.insert(deploy)
			.values(deployRow('app', 'shop', '/srv/apps/shop/releases/9', 'old999'))
			.run();
		put('/srv/apps/shop/releases/9/server.js', 'current');
		// the panel ends while the restored release starts
		const hung = (_row: unknown, o: { kind: string }) =>
			o.kind === 'restore' ? new Promise<never>(() => undefined) : Promise.resolve(outcome());
		saved.$client.close();
		void follow(
			restoreItem(run, { kind: 'app', id: 'shop' }, 'admin', { runners: { ...ok, app: hung } }),
			() => undefined
		).catch(() => undefined);
		await vi.waitFor(() =>
			expect(getSetting('restore_journal', db)?.steps.map((s) => s.op)).toContain('deploys')
		);
		await vi.waitFor(() => expect(getApp('shop', db)?.name).not.toBe('Current'));
		panelStartsAgain();
		const started: { kind: string; releaseDir?: string }[] = [];
		const back = await endInterruptedRestore({
			db,
			agent: { call } as AgentLike,
			caddy: () => Promise.resolve(),
			runners: {
				...ok,
				app: (_row, o) => {
					started.push(o);
					return Promise.resolve(outcome());
				}
			}
		});
		expect(back).toEqual({ failed: [], look: [] });
		expect(started).toEqual([
			expect.objectContaining({ kind: 'rollback', releaseDir: '/srv/apps/shop/releases/9' })
		]);
		expect(getApp('shop', db)?.name).toBe('Current');
		expect(read('/srv/apps/shop/releases/9/server.js')).toBe('current');
		expect(db.select({ commit: deploy.commit }).from(deploy).all()).toEqual([{ commit: 'old999' }]);
	});

	// regression: a record was taken back by deleting it and writing it again; the database's
	// foreign keys deleted the app's tasks with it and cut its sites loose
	it('is taken back at the next start without losing its tasks and sites', async () => {
		createApp(input('shop'), db);
		db.insert(site)
			.values(siteRow({ kind: 'app', appId: 'shop', root: null }))
			.run();
		db.insert(task)
			.values({
				id: 'nightly',
				name: 'Nightly',
				command: 'true',
				user: 'atc',
				appId: 'shop',
				cwd: '/tmp',
				schedule: '0 3 * * *',
				createdAt: NOW,
				updatedAt: NOW
			})
			.run();
		const before = { ...getApp('shop', db)!, name: 'Before' };
		setSetting(
			'restore_journal',
			{
				item: 'place:app:shop',
				startedAt: NOW,
				steps: [{ label: 'record', op: 'row', table: 'app', id: 'shop', before }]
			},
			db
		);
		expect(await endInterruptedRestore({ db, agent: { call } as AgentLike })).toEqual({
			failed: [],
			look: []
		});
		expect(getApp('shop', db)?.name).toBe('Before');
		expect(db.select().from(task).all()).toMatchObject([{ id: 'nightly', appId: 'shop' }]);
		expect(getSite('home', db)?.appId).toBe('shop');
	});
});
