import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createDb, runMigrations } from './db/index.js';
import {
	allocatePort,
	appEnv,
	appInput,
	appRecipe,
	appSharedPaths,
	branchName,
	createApp,
	DEFAULT_RECIPE,
	deleteAppRow,
	gitUrl,
	listApps,
	outerPaths,
	releaseRoots,
	updateApp,
	deployLog,
	lastOkCommit,
	listDeploySummaries,
	appUser,
	uniqueId
} from './apps.js';
import { deploy } from './db/schema.js';
import { createSite, siteInput, listSites } from './sites.js';

function freshDb() {
	const db = createDb(':memory:');
	runMigrations(db);
	return db;
}

describe('apps', () => {
	// regression (audit): two apps with the same long name shared one account and its files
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
	it('creates apps with encrypted env, unique slugs and detaches sites on delete', () => {
		const db = freshDb();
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
		// concurrency report, race F: a stop half way left the site detached from an app still listed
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
		const db = freshDb();
		const row = (status: 'ok' | 'failed', commit: string | null, n: number) => ({
			targetKind: 'app' as const,
			targetId: 'a1',
			kind: 'git' as const,
			status,
			actor: 'admin',
			startedAt: new Date(Date.UTC(2026, 0, n)).toISOString(),
			commit,
			log: `log ${n}`.repeat(1000)
		});
		db.insert(deploy)
			.values([row('ok', 'aaaa', 1), row('ok', null, 2), row('failed', 'cccc', 3)])
			.run();
		const list = listDeploySummaries('a1', 50, db, 'app');
		expect(list.map((d) => d.commit)).toEqual(['cccc', null, 'aaaa']);
		expect('log' in list[0]).toBe(false);
		// the newest *successful* deploy with a commit, not the newest record
		expect(lastOkCommit('a1', 'app', db)).toBe('aaaa');
		expect(lastOkCommit('a1', 'site', db)).toBeNull();
		expect(deployLog(list[2].id, db)?.log.startsWith('log 1')).toBe(true);
		expect(deployLog(999, db)).toBeUndefined();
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
		const db = freshDb();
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
