import { describe, expect, it } from 'vitest';
import { createDb, runMigrations } from './db/index.js';
import {
	allocatePort,
	appEnv,
	appInput,
	appRecipe,
	branchName,
	createApp,
	DEFAULT_RECIPE,
	deleteAppRow,
	envToText,
	gitUrl,
	listApps,
	parseEnvText,
	updateApp
} from './apps.js';
import { createSite, siteInput, listSites } from './sites.js';

function freshDb() {
	const db = createDb(':memory:');
	runMigrations(db);
	return db;
}

describe('apps', () => {
	it('parses and renders env text', () => {
		const env = parseEnvText('# comment\nA=1\nB="two words"\nbad line\n1X=no\nC=\'q\'\nPORT=99');
		expect(env).toEqual({ A: '1', B: 'two words', C: 'q', PORT: '99' });
		expect(envToText({ A: '1', B: 'two words' })).toBe('A=1\nB="two words"');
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
				env: { SECRET: 's3' }
			}),
			db
		);
		expect(a).toMatchObject({ id: 'shop', user: 'app-shop', dir: '/srv/apps/shop', port: 4000 });
		expect(a.envEnc).not.toContain('s3');
		expect(appEnv(a)).toEqual({ SECRET: 's3' });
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
		deleteAppRow('shop', db);
		expect(listApps(db).map((r) => r.id)).toEqual(['shop-2']);
		expect(listSites(db)[0]).toMatchObject({ appId: null, enabled: false });
	});
});
