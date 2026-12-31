import { inAppTurn } from './app-turn.js';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { retryPause } from '#lib/server/platform/retry.js';
import {
	allocatePort,
	appEnv,
	appRecipe,
	appSharedPaths,
	createApp,
	deleteAppRow,
	getApp,
	listApps,
	releaseRoots,
	updateApp,
	appUser,
	uniqueId
} from '#lib/server/apps/apps.js';
import { destroyApp, removeProcesses } from '#lib/server/apps/app-account.js';
import { appInput, DEFAULT_RECIPE, outerPaths } from '#lib/server/apps/app-input.js';
import { branchName, gitUrl } from '#lib/server/apps/source.js';
import {
	deployLog,
	liveCommit,
	listDeploySummaries,
	deployCounts
} from '#lib/server/apps/deploy-records.js';
import { deploy } from '#lib/server/db/schema.js';
import { createSite, siteInput } from '#lib/server/sites/sites.js';
import { listSites } from '#lib/server/sites/site-rows.js';
import { testDb } from '#lib/server/db/db-testing.js';

describe('apps', () => {
	// regression: two apps with the same long name shared one account and its files
	it('gives every app an account of its own', () => {
		const name = 'a very long application name indeed';
		const rows: { id: string; user: string }[] = [];
		for (let i = 0; i < 12; i++) {
			const id = uniqueId(name, rows);
			rows.push({ id, user: appUser(id) });
			expect(appUser(id)).toBe(`app-${id}`);
		}
		expect(new Set(rows.map((r) => r.user)).size).toBe(12);
		// an app of an older version, whose account was cut off
		const old = [{ id: `${'b'.repeat(28)}-2`, user: `app-${'b'.repeat(28)}` }];
		expect(uniqueId('b'.repeat(28), old)).not.toBe('b'.repeat(28));
	});
	it('drops reserved env keys and validates sources', () => {
		const parsed = appInput.parse({
			name: 'Shop',
			source: { kind: 'git', url: 'git@github.com:acme/shop.git', branch: 'main' },
			script: 'build/index.js',
			env: { PORT: '1', DATABASE_URL: 'x' }
		});
		expect(parsed.env).toEqual({ DATABASE_URL: 'x' });
		expect(parsed.recipe).toEqual(DEFAULT_RECIPE);
		expect(gitUrl.safeParse('https://github.com/acme/shop').success).toBe(true);
		expect(gitUrl.safeParse('ssh://git@host:2222/acme/shop').success).toBe(true);
		expect(gitUrl.safeParse('file:///etc/passwd').success).toBe(false);
		expect(branchName.safeParse('--upload-pack=x').success).toBe(false);
		expect(
			appInput.safeParse({ name: 'x', source: { kind: 'archive' }, script: '../x.js' }).success
		).toBe(false);
	});
	it('allocates the lowest free port', () => {
		expect(allocatePort([])).toBe(4000);
		expect(allocatePort([4000, 4001, 4003])).toBe(4002);
		expect(() => allocatePort([], { min: 1, max: 0 })).toThrow('no free port');
	});

	// regression: the 46th app of a server got 4045, which fetch refuses ("bad port"): it ran, and
	// every deploy of it ended with "health check failed (status none)"
	it('gives no port that fetch refuses to talk to', async () => {
		// nothing is connected to: what fetch does not refuse itself ends at this dispatcher
		const dispatcher = {
			dispatch: () => {
				throw new Error('asked');
			}
		};
		const refused = (port: number) =>
			fetch(`http://127.0.0.1:${port}/`, { dispatcher } as unknown as RequestInit).then(
				() => false,
				(e: Error) => (e.cause as Error | undefined)?.message === 'bad port'
			);
		const given: number[] = [];
		for (;;) {
			try {
				given.push(allocatePort(given));
			} catch {
				break;
			}
		}
		expect(given).toHaveLength(998);
		const all = Array.from({ length: 1000 }, (_, i) => 4000 + i);
		const bad: number[] = [];
		for (const port of all) if (await refused(port)) bad.push(port);
		expect(bad).toEqual([4045, 4190]);
		expect(given.filter((p) => bad.includes(p))).toEqual([]);
	});
	it('creates apps with encrypted env, unique slugs and detaches sites on delete', () => {
		const db = testDb();
		const a = createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'archive' },
				script: 'index.js',
				env: { SECRET: 'a-long-secret-value' }
			}),
			db
		);
		expect(a).toMatchObject({ id: 'shop', user: 'app-shop', dir: '/srv/apps/shop', port: 4000 });
		expect(a.envEnc).not.toContain('a-long-secret-value');
		expect(appEnv(a)).toEqual({ SECRET: 'a-long-secret-value' });
		const b = createApp(
			appInput.parse({ name: 'shop', source: { kind: 'archive' }, script: 'index.js' }),
			db
		);
		expect(b).toMatchObject({ id: 'shop-2', port: 4001 });
		const upd = updateApp(
			'shop',
			{
				...appInput.parse({
					name: 'Shop 2',
					source: { kind: 'archive' },
					script: 'server.js',
					env: {},
					recipe: [{ name: 'x', command: 'npm test', timeoutMs: 5000 }]
				})
			},
			db
		);
		expect(upd.script).toBe('server.js');
		expect(appRecipe(upd)).toEqual([{ name: 'x', command: 'npm test', timeoutMs: 5000 }]);
		createSite(
			siteInput.parse({ name: 'Shop', domains: 'shop.test', kind: 'app', appId: 'shop' }),
			db
		);
		// regression: a stop half way left the site detached from an app still listed
		db.run(
			sql`CREATE TRIGGER keep_app BEFORE DELETE ON app BEGIN SELECT RAISE(ABORT, 'stop'); END`
		);
		expect(() => deleteAppRow('shop', db)).toThrow('stop');
		expect(listSites(db)[0]).toMatchObject({ appId: 'shop', enabled: true });
		db.run(sql`DROP TRIGGER keep_app`);
		deleteAppRow('shop', db);
		expect(listApps(db).map((r) => r.id)).toEqual(['shop-2']);
		expect(listSites(db)[0]).toMatchObject({ appId: null, enabled: false });
	});

	it('lists deploys without their logs, finds the last successful commit in one query', () => {
		const db = testDb();
		const row = (status: 'ok' | 'failed', commit: string | null, n: number) => ({
			targetKind: 'app' as const,
			targetId: 'a1',
			kind: 'git' as const,
			status,
			actor: 'admin',
			startedAt: new Date(Date.UTC(2026, 0, n)).toISOString(),
			commit,
			releaseDir: `/srv/a1/releases/r${status === 'ok' ? 1 : n}`,
			log: `log ${n}`.repeat(1000)
		});
		db.insert(deploy)
			.values([row('ok', 'aaaa', 1), row('ok', null, 2), row('failed', 'cccc', 3)])
			.run();
		const list = listDeploySummaries('a1', 50, db, 'app');
		expect(list.map((d) => d.commit)).toEqual(['cccc', null, 'aaaa']);
		expect('log' in list[0]).toBe(false);
		// the newest good record went back to the release of the first
		expect(liveCommit('a1', 'app', db)).toBe('aaaa');
		expect(liveCommit('a1', 'site', db)).toBeNull();
		expect(deployLog(list[2].id, db)?.log.startsWith('log 1')).toBe(true);
		expect(deployLog(999, db)).toBeUndefined();
	});
});

// regression: C2 counted as deployed while the app had gone back to C1
it('knows the commit that runs after a going back, and none for an uploaded release', () => {
	const db = testDb();
	const add = (kind: 'git' | 'rollback' | 'archive', release: string, commit: string | null) =>
		db
			.insert(deploy)
			.values({
				targetKind: 'site',
				targetId: 'blog',
				kind,
				status: 'ok',
				actor: 'admin',
				startedAt: new Date().toISOString(),
				releaseDir: `/srv/sites/blog/releases/${release}`,
				commit
			})
			.run();
	add('git', 'r1', 'c1');
	add('git', 'r2', 'c2');
	expect(liveCommit('blog', 'site', db)).toBe('c2');
	add('rollback', 'r1', null);
	expect(liveCommit('blog', 'site', db)).toBe('c1');
	add('archive', 'r3', null);
	expect(liveCommit('blog', 'site', db)).toBeNull();
});

// regression: the releases tab read up to 10 000 records to count a few of them
describe('what the releases tab counts', () => {
	it('counts the failed deploys and knows the folders on the disk, without reading every record', () => {
		const db = testDb();
		const row = (n: number, status: 'ok' | 'failed', targetId = 'a1') => ({
			targetKind: 'app' as const,
			targetId,
			kind: 'git' as const,
			status,
			actor: 'admin',
			startedAt: new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString(),
			releaseDir: `/srv/${targetId}/releases/r${n}`
		});
		const many = Array.from({ length: 1200 }, (_, i) => row(i, i % 3 === 0 ? 'failed' : 'ok'));
		for (let i = 0; i < many.length; i += 200)
			db.insert(deploy)
				.values(many.slice(i, i + 200))
				.run();
		db.insert(deploy)
			.values([row(3, 'failed', 'a2')])
			.run();
		const onDisk = ['/srv/a1/releases/r0', '/srv/a1/releases/r1', '/srv/a1/releases/left-over'];
		const counts = deployCounts('a1', 'app', onDisk, db);
		expect(counts.failed).toBe(400);
		expect([...counts.knownDirs].sort()).toEqual(onDisk.slice(0, 2));
		expect([...counts.failedDirs]).toEqual(['/srv/a1/releases/r0']);
		// the tab itself shows the newest twenty
		expect(listDeploySummaries('a1', 20, db, 'app')).toHaveLength(20);
		expect(deployCounts('a1', 'app', [], db)).toMatchObject({ failed: 400 });
		expect(deployCounts('a1', 'site', onDisk, db).failed).toBe(0);
	});
});

describe('kept paths', () => {
	const input = (sharedPaths: string[]) =>
		appInput.safeParse({ name: 'Shop', source: { kind: 'archive' }, sharedPaths });

	// with a folder and a path inside it on the list, the deploy removed the inner one through the
	// link it had just made for the outer one
	it('keeps only the outer one of a folder and a path inside it', () => {
		expect(outerPaths(['uploads/2026', 'uploads', 'data/app.db', 'uploads', 'uploads2'])).toEqual([
			'uploads',
			'data/app.db',
			'uploads2'
		]);
		expect(input(['public/uploads/thumbs', 'public/uploads/']).data?.sharedPaths).toEqual([
			'public/uploads'
		]);
		// a list saved before this rule is read the same way
		expect(appSharedPaths({ sharedPaths: '["a/b","a"]' })).toEqual(['a']);
	});

	it('does not take the names the panel keeps under shared/ for itself', () => {
		for (const p of ['.ssh', '.ssh/keys', '.replaced', '.before-deploy/x'])
			expect(input([p]).success, p).toBe(false);
		expect(input(['.sshd', 'data/.ssh']).success).toBe(true);
	});

	it('knows every folder inside a release the app has lived in', () => {
		const db = testDb();
		const row = createApp(appInput.parse({ name: 'Shop', source: { kind: 'archive' } }), db);
		const made = (rootDir: string) =>
			db
				.insert(deploy)
				.values({
					targetKind: 'app',
					targetId: row.id,
					kind: 'archive',
					status: 'ok',
					actor: 'a',
					startedAt: '2026-12-01T00:00:00.000Z',
					rootDir
				})
				.run();
		made('apps/web');
		made('');
		made('apps/web');
		expect(releaseRoots({ id: row.id, rootDir: 'web' }, db).sort()).toEqual([
			'',
			'apps/web',
			'web'
		]);
	});
});

// regression: an app was deleted "ok" while its processes stayed in pm2: the list that could
// not be read fell back to one name, and a removal that failed was dropped without a word
describe('taking the processes of an app away', () => {
	const pm2 = (answers: Record<string, unknown>) => {
		const calls: [string, unknown][] = [];
		const a = {
			call: (op: string, params: { name?: string }) => {
				calls.push([op, params]);
				const answer = answers[op === 'pm2.action' ? `delete ${params.name}` : op];
				return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer ?? {});
			}
		} as unknown as Parameters<typeof removeProcesses>[1];
		return { a, calls };
	};
	const list = {
		processes: [{ name: 'app-shop' }, { name: 'app-shop:worker' }, { name: 'app-x' }]
	};

	it('removes every process of the app; one pm2 no longer has counts as removed', async () => {
		retryPause.ms = 0;
		const { a, calls } = pm2({
			'pm2.list': list,
			'delete app-shop:worker': new AgentError('not_found', 'process not found')
		});
		await inAppTurn('shop', () => removeProcesses('shop', a));
		expect(calls.filter(([op]) => op === 'pm2.action').map(([, p]) => p)).toEqual([
			{ name: 'app-shop', action: 'delete' },
			{ name: 'app-shop:worker', action: 'delete' }
		]);
	});

	it('fails with the name when a process stays, and when pm2 does not list them', async () => {
		retryPause.ms = 0;
		const stays = pm2({ 'pm2.list': list, 'delete app-shop': new Error('daemon busy') });
		await expect(inAppTurn('shop', () => removeProcesses('shop', stays.a))).rejects.toThrow(
			'process app-shop was not removed: daemon busy'
		);
		// asked three times before it is given up
		expect(stays.calls.filter(([op]) => op === 'pm2.action')).toHaveLength(3);
		const silent = pm2({ 'pm2.list': new Error('timeout') });
		await expect(inAppTurn('shop', () => removeProcesses('shop', silent.a))).rejects.toThrow(
			'the processes could not be listed: timeout'
		);
		expect(silent.calls.some(([op]) => op === 'pm2.action')).toBe(false);
	});

	it('keeps the record of an app whose processes could not be removed', async () => {
		retryPause.ms = 0;
		const db = testDb();
		const row = createApp(appInput.parse({ name: 'Shop', source: { kind: 'archive' } }), db);
		const { a } = pm2({ 'pm2.list': new Error('timeout') });
		await expect(destroyApp(row, db, a)).rejects.toThrow('could not be listed');
		expect(getApp(row.id, db)).toBeDefined();
	});
});
