import { describe, expect, it } from 'vitest';
import { createApp, getApp, updateApp } from '#lib/server/apps/apps.js';
import { appInput, DEFAULT_RECIPE, PHP_RECIPE, recipeFor } from '#lib/server/apps/app-input.js';
import { inputOf, issueErrors } from '#lib/server/apps/action-outcome.js';
import { appTaskEnv } from '#lib/server/apps/app-scripts.js';
import { overlay } from '#lib/server/apps/app-form.js';
import { fakeAgent, okFetch } from '#lib/server/apps/deploy-testing.js';
import { appPath } from '#lib/server/apps/deploy-context.js';
import { recipeToSteps } from '#lib/server/apps/deploy-steps.js';
import { runDeploy } from '#lib/server/apps/deploy.js';
import { phpOf, phpSettings } from '#lib/server/apps/php-settings.js';
import { planFromPhp } from '#lib/server/apps/start-php.js';
import { testDb } from '#lib/server/db/db-testing.js';

const form = {
	name: 'Blog',
	runtime: 'php',
	phpVersion: '8.4',
	phpDir: '/public/',
	phpMemory: '128',
	phpUpload: '10',
	phpSeconds: '30',
	phpChildren: '3'
};
const source = { kind: 'archive' };
const blog = () =>
	appInput.parse({
		...(overlay(form, {}) as object),
		source,
		recipe: PHP_RECIPE,
		healthPath: null
	});

describe('the form of an app on PHP', () => {
	it('becomes its settings, and the ways a Node app starts are emptied', () => {
		const input = overlay(
			{ ...form, startMode: 'script', script: 'server.js', instances: '4', execMode: 'cluster' },
			{}
		);
		expect(appInput.parse({ ...(input as object), source })).toMatchObject({
			php: { version: '8.4', dir: 'public', memory: 128, upload: 10, seconds: 30, children: 3 },
			script: '',
			instances: 1,
			execMode: 'fork'
		});
		expect(overlay({ runtime: 'node' }, { php: phpSettings.parse({ version: '8.4' }) })).toEqual({
			php: null
		});
	});

	it('says which field is wrong', () => {
		const bad = { ...form, phpVersion: '5.2', phpDir: '../etc', phpMemory: '1', phpChildren: 'x' };
		const parsed = appInput.safeParse({ ...(overlay(bad, {}) as object), source });
		expect(parsed.success).toBe(false);
		expect(Object.keys(issueErrors(parsed.error!)).sort()).toEqual([
			'phpChildren',
			'phpDir',
			'phpMemory',
			'phpVersion'
		]);
	});

	it('changes the steps it came with along with the runtime, never steps somebody wrote', () => {
		const php = phpSettings.parse({ version: '8.4' });
		const own = [{ name: 'x', command: 'make', timeoutMs: 1000 }];
		expect(recipeFor(php, DEFAULT_RECIPE)).toBe(PHP_RECIPE);
		expect(recipeFor(null, PHP_RECIPE)).toBe(DEFAULT_RECIPE);
		expect(recipeFor(php, own)).toBe(own);
	});

	it('is read back from the row, and a damaged one starts nothing', async () => {
		const db = testDb();
		const row = createApp(blog(), db);
		expect(inputOf(row).php).toEqual(phpOf(row));
		updateApp(row.id, { ...inputOf(row), php: null }, db);
		expect(getApp(row.id, db)!.php).toBeNull();
		const broken = { ...row, php: '{"version":"1.0"}' };
		await expect(planFromPhp(broken, '/r', () => Promise.resolve(true))).rejects.toThrow(
			'cannot be read'
		);
	});
});

describe('starting an app on PHP', () => {
	it('hands the panel’s own server the version, the folder and the limits', async () => {
		const row = createApp(blog(), testDb());
		const plan = await planFromPhp(row, '/r', () => Promise.resolve(true));
		expect(plan!.entries).toMatchObject([
			{
				script: '/bin/bash',
				interpreter: 'none',
				args: [
					'/opt/atc-server/current/install/php-server.sh',
					'8.4',
					'public',
					`${row.dir}/.php`,
					'memory=128',
					'upload=10',
					'seconds=30',
					'children=3'
				]
			}
		]);
		await expect(planFromPhp(row, '/r', () => Promise.resolve(false))).rejects.toThrow(
			'folder "public" is not in the release'
		);
		expect(await planFromPhp({ ...row, php: null }, '/r', () => Promise.resolve(true))).toBeNull();
	});

	it('finds its own PHP before anything else, and a Node app finds none', () => {
		const row = createApp(blog(), testDb());
		expect(appPath('/n/bin/node', row)[0]).toBe('/opt/atc-server/php/8.4/bin');
		expect(appPath('/n/bin/node')[0]).toBe('/n/bin');
	});

	it("gives a scheduled task of the app its PHP by name, before the system's", () => {
		const env = appTaskEnv(createApp(blog(), testDb()), '/srv/apps/blog/current');
		const path = env.PATH.split(':');
		expect(path).toContain('/opt/atc-server/php/8.4/bin');
		expect(path.indexOf('/opt/atc-server/php/8.4/bin')).toBeLessThan(path.indexOf('/usr/bin'));
	});

	it('passes Composer over where there is nothing for it', () => {
		const [composer] = recipeToSteps(PHP_RECIPE, '/r');
		expect(composer.cmd).toBe('bash');
		expect(composer.args[1]).toContain('no composer.json');
		expect(composer.args.slice(3)).toEqual([
			'install',
			'--no-dev',
			'--no-interaction',
			'--optimize-autoloader'
		]);
	});

	it.each([
		['is installed by the deploy that misses it', [], ['php.list', 'php.install']],
		['is left alone where it is there', [{ version: '8.4', release: '8.4.29' }], ['php.list']]
	])('a version %s', async (_name, versions, expected) => {
		const db = testDb();
		const row = createApp(blog(), db);
		const { agent, calls } = fakeAgent({});
		const real = agent.call.bind(agent) as (...a: unknown[]) => unknown;
		agent.call = ((op: string, params: unknown, o?: unknown) => {
			if (!op.startsWith('php.')) return real(op, params, o);
			calls.push({ op, params });
			return Promise.resolve(op === 'php.list' ? { versions } : { ok: true, release: '8.4.29' });
		}) as never;
		const out = await runDeploy(
			row,
			{ kind: 'archive', archivePath: '/tmp/a.tgz', actor: 'a' },
			{
				agent,
				db,
				fetch: okFetch,
				arch: 'x64',
				nodeExec: '/opt/node',
				settleMs: 0,
				pinNode: 'v24.1.0'
			}
		);
		expect(out.error).toBeNull();
		expect(calls.map((c) => c.op).filter((op) => op.startsWith('php.'))).toEqual(expected);
		// it runs on PHP: no Node of its own is fetched and pinned for it
		expect(calls.map((c) => c.op)).not.toContain('runtime.install');
		expect(getApp(row.id, db)!.nodeVersion).toBeNull();
	});
});
