import { describe, expect, it } from 'vitest';
import { nodeRange, profileRepo, sqlitePath } from './repo-profile.js';

const pkg = (v: object) => JSON.stringify(v);

describe('profileRepo', () => {
	it('takes the Node version from the most specific file and says where from', () => {
		const files = {
			'package.json': pkg({ engines: { node: '>=18' }, volta: { node: '20.11.1' } }),
			'.nvmrc': '# pinned\nv22\n'
		};
		expect(profileRepo([], files).node).toEqual({ range: '22', source: '.nvmrc' });
		delete (files as Record<string, string>)['.nvmrc'];
		expect(profileRepo([], files).node).toEqual({
			range: '20.11.1',
			source: 'package.json › volta.node'
		});
		expect(
			profileRepo([], { '.tool-versions': 'python 3.12\nnodejs 20.10.0\n' }).node?.source
		).toBe('.tool-versions');
		expect(profileRepo([], { '.nvmrc': 'lts/iron' }).node).toBeNull();
		expect(profileRepo([], { 'package.json': '{ broken' }).node).toBeNull();
	});

	it('reads ranges, not aliases', () => {
		expect(nodeRange('v20.11.1')).toBe('20.11.1');
		expect(nodeRange('>=18 <21')).toBe('>=18 <21');
		expect(nodeRange('^20 || ^22')).toBe('^20 || ^22');
		expect(nodeRange('node')).toBeNull();
		expect(nodeRange('$(rm -rf /)')).toBeNull();
	});

	it('names the package manager the deploy will use', () => {
		const files = { 'package.json': pkg({}) };
		expect(profileRepo(['pnpm-lock.yaml'], files).packageManager).toEqual({
			name: 'pnpm',
			source: 'pnpm-lock.yaml'
		});
		expect(
			profileRepo(['yarn.lock'], { 'package.json': pkg({ packageManager: 'pnpm@9.1.0' }) })
				.packageManager.name
		).toBe('pnpm');
		expect(profileRepo([], files).packageManager.name).toBe('npm');
	});

	it('lists the example variables, offers fresh values for secrets and skips what the panel sets', () => {
		const env = profileRepo([], {
			'.env.example': [
				'# database',
				'DATABASE_URL=postgres://user:pass@localhost/db',
				'SESSION_SECRET=',
				'API_KEY=your-api-key-here',
				'PUBLIC_KEY_URL=https://example.com/key',
				'PORT=3000',
				'NODE_ENV=development',
				// regression: a repository proposed what the dynamic loader obeys
				'LD_PRELOAD=./lib/fast.so',
				'LD_LIBRARY_PATH=./lib'
			].join('\n'),
			'.env.sample': 'DATABASE_URL=other\nEXTRA=1\nLD_AUDIT=./audit.so'
		}).env;
		expect(env.map((e) => [e.key, e.secret, e.source])).toEqual([
			['DATABASE_URL', false, '.env.example'],
			['SESSION_SECRET', true, '.env.example'],
			['API_KEY', true, '.env.example'],
			['PUBLIC_KEY_URL', false, '.env.example'],
			['EXTRA', false, '.env.sample']
		]);
	});

	it('keeps SQLite files and data folders out of the release directory', () => {
		const shared = profileRepo(['public/uploads/.gitkeep', 'src/data/.gitkeep'], {
			'.env.example': 'DATABASE_URL=file:./data/app.db\nCACHE_DB=cache.sqlite',
			'prisma/schema.prisma':
				'datasource db {\n  provider = "sqlite"\n  url      = "file:./dev.db"\n}',
			'.gitignore': 'node_modules\n/storage/\n*.db\nbuild\n.env\nlogs/app.sqlite\n'
		}).sharedPaths;
		expect(shared).toEqual([
			{ path: 'data', source: '.env.example › DATABASE_URL' },
			{ path: 'cache.sqlite', source: '.env.example › CACHE_DB' },
			{ path: 'prisma', source: 'prisma/schema.prisma' },
			{ path: 'storage', source: '.gitignore' },
			{ path: 'logs', source: '.gitignore' },
			{ path: 'public/uploads', source: 'public/uploads/.gitkeep' },
			{ path: 'src/data', source: 'src/data/.gitkeep' }
		]);
	});

	it('never suggests a path outside the release', () => {
		expect(sqlitePath('file:../outside.db')).toBeNull();
		expect(sqlitePath('file:/var/lib/app.db')).toBeNull();
		expect(sqlitePath('postgres://h/db.db')).toBeNull();
		expect(sqlitePath('file:../dev.db', 'prisma')).toBe('dev.db');
		expect(sqlitePath('file:./x.db?mode=rwc')).toBe('x.db');
	});

	it('knows a repository without package.json is no Node app', () => {
		expect(profileRepo(['index.html'], {}).isNode).toBe(false);
	});
});

describe('projects in folders', () => {
	const list = [
		'package.json',
		'pnpm-lock.yaml',
		'apps/web/package.json',
		'apps/web/.nvmrc',
		'packages/ui/package.json',
		'packages/ui/test/fixtures/package.json'
	];
	it('offers the folders of a repository that is no app itself', () => {
		const files = { 'package.json': '{"workspaces":["apps/*"]}' };
		expect(profileRepo(list, files).folders).toEqual(['apps/web', 'packages/ui']);
		expect(profileRepo(list, { 'package.json': '{"scripts":{"start":"node ."}}' }).folders).toEqual(
			[]
		);
		expect(profileRepo(['web/package.json'], {}).folders).toEqual(['web']);
	});
	it('reads one folder, with the lock file of the workspace', () => {
		const p = profileRepo(list, { 'package.json': '{}', '.nvmrc': '22' }, 'apps/web');
		expect(p).toMatchObject({
			isNode: true,
			folders: [],
			packageManager: { name: 'pnpm' },
			node: { range: '22' }
		});
	});

	it('tells a PHP project, the folder visitors reach and the version it asks for', () => {
		const composer = (o: object) => ({ 'composer.json': pkg(o) });
		expect(
			profileRepo(['public/index.php', 'index.php'], composer({ require: { php: '^8.2' } })).php
		).toEqual({ range: '^8.2', dir: 'public', source: 'composer.json' });
		const platform = { require: { php: '^8.1' }, config: { platform: { php: '8.3.1' } } };
		expect(profileRepo(['web/index.php'], composer(platform)).php).toMatchObject({
			range: '8.3.1',
			dir: 'web'
		});
		expect(profileRepo(['index.php'], {}).php).toEqual({
			range: '*',
			dir: '',
			source: 'index.php'
		});
		// a package.json that only builds the assets does not make it a Node project; a server does
		const assets = { 'package.json': pkg({ scripts: { build: 'vite build' } }) };
		expect(profileRepo(['public/index.php'], assets).php?.dir).toBe('public');
		const server = { 'package.json': pkg({ scripts: { start: 'node .' } }) };
		expect(profileRepo(['public/index.php'], server).php).toBeNull();
		// a library has nothing to show
		expect(profileRepo(['src/A.php'], composer({})).php).toBeNull();
	});

	it('knows what a Laravel project needs: a key of its own form, no error pages, its storage', () => {
		const files = {
			'composer.json': pkg({ require: { php: '^8.3' } }),
			'.env.example': 'APP_ENV=local\nAPP_KEY=\nAPP_DEBUG=true\nDB_CONNECTION=sqlite\n',
			// the link of `storage:link` and what a desktop leaves behind are nothing to keep
			'.gitignore': '/public/storage\nThumbs.db\n'
		};
		const found = profileRepo(['artisan', 'public/index.php'], files);
		const of = (key: string) => found.env.find((e) => e.key === key);
		expect(of('APP_KEY')).toMatchObject({ secret: true, form: 'base64' });
		expect(of('APP_ENV')?.example).toBe('production');
		expect(of('APP_DEBUG')?.example).toBe('false');
		expect(found.sharedPaths.map((p) => p.path)).toEqual(['storage', 'database/database.sqlite']);
		// the same names in another project are left as they are
		const other = profileRepo(['public/index.php'], files);
		expect(other.env.find((e) => e.key === 'APP_ENV')?.example).toBe('local');
		expect(other.sharedPaths.map((p) => p.path)).toEqual(['public/storage']);
	});
});
