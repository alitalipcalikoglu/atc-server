import { describe, expect, it } from 'vitest';
import { encryptSecret } from '#lib/server/crypto.js';
import { appEnv, createApp, getApp } from '#lib/server/apps/apps.js';
import { appInput } from '#lib/server/apps/app-input.js';
import { fakeAgent, okFetch } from '#lib/server/apps/deploy-testing.js';
import { runDeploy } from '#lib/server/apps/deploy.js';
import { settingsOfRelease } from '#lib/server/apps/release-settings.js';
import { restartCurrent } from '#lib/server/apps/restart.js';
import { testDb } from '#lib/server/db/db-testing.js';
import { app } from '#lib/server/db/schema.js';
import { createTask, tasksAfterDeploy } from '#lib/server/host/tasks.js';

// regression: a release gone back to was started with the Node version and the start file of the newer
describe('the settings of a release', () => {
	const setup = async (env: Record<string, string> = {}) => {
		const db = testDb();
		const input = appInput.parse({
			name: 'Shop',
			source: { kind: 'git', url: 'https://github.com/acme/shop.git', branch: 'main' },
			script: 'old.js',
			nodeVersion: 'v22.1.0',
			healthPath: null,
			env
		});
		createApp(input, db);
		const run = (
			hour: number,
			opts: { crash?: boolean; releaseDir?: string; noNode?: string } = {}
		) => {
			const { agent, calls } = fakeAgent({ crash: opts.crash });
			const real = agent.call.bind(agent);
			agent.call = ((op: string, params: { path?: string; version?: string }, o?: unknown) =>
				opts.noNode &&
				((op === 'fs.stat' && params.path?.includes(opts.noNode)) || op === 'runtime.install')
					? Promise.reject(new Error('no such version'))
					: (real as (...a: unknown[]) => unknown)(op, params, o)) as never;
			const lines: string[] = [];
			return runDeploy(
				getApp('shop', db)!,
				{
					kind: opts.releaseDir ? 'rollback' : 'git',
					releaseDir: opts.releaseDir,
					actor: 'a',
					emit: (l) => lines.push(l)
				},
				{
					agent,
					db,
					fetch: okFetch,
					now: () => new Date(Date.UTC(2026, 11, 14, hour)),
					arch: 'x64',
					nodeExec: '/opt/node',
					settleMs: 0
				}
			).then((out) => {
				const start = calls.filter((c) => c.op === 'pm2.start').at(-1)!;
				return { out, lines, started: JSON.stringify(start.params) };
			});
		};
		const first = await run(10);
		expect(first.out.status).toBe('ok');
		const change = () => db.update(app).set({ nodeVersion: 'v24.2.0', script: 'new.js' }).run();
		return { db, run, change, first: first.out.releaseDir! };
	};

	it('come back with it when a deploy fails', async () => {
		const { db, run, change } = await setup();
		change();
		const { out, lines, started } = await run(11, { crash: true });
		expect(out.status).toBe('rolled_back');
		expect(started).toContain('old.js');
		expect(started).toContain('node-v22.1.0-linux-x64');
		expect(getApp('shop', db)).toMatchObject({ nodeVersion: 'v22.1.0', script: 'old.js' });
		expect(lines.join('\n')).toContain('nodeVersion v22.1.0 (was v24.2.0)');
		expect(out.error).toContain('settings the previous release ran with are back');
	});

	// regression: a wrong variable was given to the release gone back to as well, and it failed too
	it('come back with the variables it ran with, and leave those saved since alone', async () => {
		const { db, run, first } = await setup({ DB_URL: 'right' });
		const save = (env: Record<string, string>) =>
			db
				.update(app)
				.set({ envEnc: encryptSecret(JSON.stringify(env)) })
				.run();
		save({ DB_URL: 'wrong', NEW_KEY: 'x' });
		const failed = await run(11, { crash: true });
		expect(failed.out.status).toBe('rolled_back');
		expect(failed.started).toContain('right');
		expect(failed.started).not.toContain('NEW_KEY');
		expect(failed.lines.join('\n')).toContain('other values are saved for: DB_URL, NEW_KEY');
		expect(appEnv(getApp('shop', db)!)).toEqual({ DB_URL: 'wrong', NEW_KEY: 'x' });
		// one gone back to by hand gets those of now: its own may name a password renewed since
		await run(12);
		const back = await run(13, { releaseDir: first });
		expect(back.out.status).toBe('ok');
		expect(back.started).toContain('wrong');
	});

	it('come back with it in a rollback, and not when that fails', async () => {
		const { db, run, change, first } = await setup();
		change();
		const second = (await run(11)).out.releaseDir!;
		const failed = await run(12, { crash: true, releaseDir: first });
		expect(failed.out.status).toBe('rolled_back');
		expect(failed.started).toContain('new.js');
		expect(failed.started).toContain('node-v24.2.0-linux-x64');
		expect(getApp('shop', db)).toMatchObject({ nodeVersion: 'v24.2.0', script: 'new.js' });
		const back = await run(13, { releaseDir: first });
		expect(back.out.status).toBe('ok');
		expect(back.started).toContain('old.js');
		expect(getApp('shop', db)).toMatchObject({ nodeVersion: 'v22.1.0', script: 'old.js' });
		expect(settingsOfRelease('shop', second, db)?.script).toBe('new.js');
	});

	// regression: the tasks went on with the folder of the Node version of the newer release
	it('take the tasks of the app along to its Node version', async () => {
		const { db, run, change, first } = await setup();
		change();
		createTask(
			{
				...{ name: 'Nightly', command: 'node x.js', appId: 'shop', user: 'shop', cwd: '/srv' },
				...{ schedule: '0 3 * * *', timeoutMin: 60, persistent: 'off', notify: 'fail' }
			},
			db
		);
		await run(11);
		await run(12, { releaseDir: first });
		// what the end of every deploy calls (panel/boot.ts)
		const { agent, calls } = fakeAgent({});
		await tasksAfterDeploy('shop', db, agent);
		const sent = JSON.stringify(calls.filter((c) => c.op === 'tasks.sync'));
		expect(sent).toContain('node-v22.1.0-linux');
		expect(sent).not.toContain('node-v24.2.0');
	});

	it('are used without a Node version that cannot be had any more', async () => {
		const { run, change, first } = await setup();
		change();
		await run(11);
		const { out, started } = await run(12, { releaseDir: first, noNode: 'v22.1.0' });
		expect(out.status).toBe('ok');
		expect(started).toContain('old.js');
		expect(started).toContain('node-v24.2.0-linux-x64');
	});

	it('are those of its last start, and unknown for a release of before', async () => {
		const { db, change, first } = await setup();
		change();
		const { agent } = fakeAgent();
		await restartCurrent(getApp('shop', db)!, { agent, db, arch: 'x64', nodeExec: '/opt/node' });
		expect(settingsOfRelease('shop', first, db)).toMatchObject({
			nodeVersion: 'v24.2.0',
			script: 'new.js'
		});
		expect(settingsOfRelease('shop', '/srv/apps/shop/releases/none', db)).toBeNull();
	});
});
