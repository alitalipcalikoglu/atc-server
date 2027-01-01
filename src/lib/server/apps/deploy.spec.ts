// A deploy from the clone to the running process.
import { fakeAgent, okFetch, upAfterStarts } from './deploy-testing.js';
import { describe, expect, it } from 'vitest';
import { ENV_KEYS_VAR } from './env-file.js';
import { encryptSecret } from '#lib/server/crypto.js';
import { gitAccount } from '#lib/server/db/schema.js';
import {
	createApp,
	getApp,
	setCurrentRelease,
	setStartAfterDeploy,
	updateApp
} from '#lib/server/apps/apps.js';
import { appInput } from '#lib/server/apps/app-input.js';
import { lastStartedWith } from '#lib/server/apps/deploy-records.js';
import { buildRetry } from '#lib/server/apps/deploy-steps.js';
import { restartCurrent } from '#lib/server/apps/restart.js';
import { runDeploy } from '#lib/server/apps/deploy.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { listDeploys, testDb } from '#lib/server/db/db-testing.js';

describe('runDeploy', () => {
	// a failed build is tried again after a pause; here without waiting
	buildRetry.ms = 0;
	const now = () => new Date('2026-12-14T15:00:00Z');

	// regression: the deploy started its process with the row it was queued with; a variable
	// saved while it built was passed over, and its start brought the old value back
	it('starts the process with what is saved when the start comes, not when the deploy began', async () => {
		const db = testDb();
		const input = {
			name: 'Shop',
			source: { kind: 'git', url: 'git@github.com:acme/shop.git', branch: 'main' },
			script: 'index.js'
		};
		const row = createApp(appInput.parse({ ...input, env: { TOKEN: 'old' } }), db);
		const { agent, calls } = fakeAgent();
		await runDeploy(
			row,
			{
				kind: 'git',
				actor: 'admin',
				// saved while the deploy is at its first steps
				emit: (l) => {
					if (l.includes('clone'))
						updateApp(row.id, appInput.parse({ ...input, env: { TOKEN: 'new' } }), db);
				}
			},
			{ agent, db, fetch: okFetch, now, arch: 'x64', nodeExec: '/opt/node', settleMs: 0 }
		);
		const start = calls.find((c) => c.op === 'pm2.start')!.params as { env: { TOKEN: string } };
		expect(start.env.TOKEN).toBe('new');
	});

	// regression: an app without a chosen version ran with the panel's Node file, which a
	// panel update replaces
	it("gives an app without a Node version the panel's one of that moment, and keeps it", async () => {
		const db = testDb();
		const row = createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'git@github.com:acme/shop.git', branch: 'main' },
				script: 'index.js'
			}),
			db
		);
		const d = (pinNode: string, agent: AgentLike) => ({
			agent,
			db,
			fetch: okFetch,
			now,
			arch: 'x64' as const,
			nodeExec: '/opt/node',
			pinNode,
			settleMs: 0
		});
		const first = fakeAgent();
		expect(
			(await runDeploy(row, { kind: 'git', actor: 'a' }, d('v22.11.0', first.agent))).status
		).toBe('ok');
		expect(getApp('shop', db)!.nodeVersion).toBe('v22.11.0');
		expect(first.calls.find((c) => c.op === 'pm2.start')?.params).toMatchObject({
			interpreter: '/opt/atc-server/runtimes/node-v22.11.0-linux-x64/bin/node'
		});
		// the panel was updated to another Node: the app stays where it is
		const later = fakeAgent();
		await runDeploy(
			getApp('shop', db)!,
			{ kind: 'git', actor: 'a' },
			{ ...d('v24.1.0', later.agent), now: () => new Date('2026-12-14T16:00:00Z') }
		);
		expect(getApp('shop', db)!.nodeVersion).toBe('v22.11.0');
		expect(later.calls.find((c) => c.op === 'pm2.start')?.params).toMatchObject({
			interpreter: '/opt/atc-server/runtimes/node-v22.11.0-linux-x64/bin/node'
		});
	});

	it("goes on with the panel's Node when its version cannot be installed", async () => {
		const db = testDb();
		const row = createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'git@github.com:acme/shop.git', branch: 'main' },
				script: 'index.js'
			}),
			db
		);
		const { agent, calls } = fakeAgent();
		const call = agent.call.bind(agent);
		agent.call = ((op: string, params: { path?: string }, o?: unknown) =>
			op === 'runtime.install' || (op === 'fs.stat' && params.path?.includes('/runtimes/'))
				? Promise.reject(new Error('no route to host'))
				: (call as (...a: unknown[]) => Promise<unknown>)(op, params, o)) as never;
		const out = await runDeploy(
			row,
			{ kind: 'git', actor: 'a' },
			{
				agent,
				db,
				fetch: okFetch,
				now,
				arch: 'x64',
				nodeExec: '/opt/node',
				pinNode: 'v22.11.0',
				settleMs: 0
			}
		);
		expect(out.status).toBe('ok');
		expect(getApp('shop', db)!.nodeVersion).toBeNull();
		expect(calls.find((c) => c.op === 'pm2.start')?.params).toMatchObject({
			interpreter: '/opt/node'
		});
	});

	it('clones, runs the recipe, switches, starts and records the deploy', async () => {
		const db = testDb();
		const row = createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'git@github.com:acme/shop.git', branch: 'main' },
				script: 'index.js',
				nodeEnv: 'development',
				env: { A: '1' }
			}),
			db
		);
		const { agent, calls } = fakeAgent();
		const lines: string[] = [];
		const out = await runDeploy(
			row,
			{ kind: 'git', actor: 'admin', emit: (l) => lines.push(l) },
			{ agent, db, fetch: okFetch, now, arch: 'x64', nodeExec: '/opt/node', settleMs: 0 }
		);
		expect(out).toMatchObject({
			status: 'ok',
			commit: 'abc123',
			releaseDir: '/srv/apps/shop/releases/20261214-150000'
		});
		const steps = calls
			.filter((c) => c.op === 'job.runSteps')
			.flatMap((c) => (c.params as { steps: { name: string }[] }).steps.map((s) => s.name));
		expect(steps.slice(0, 8)).toEqual([
			'clone',
			'commit',
			'submodules',
			'inspect',
			'env-file',
			'install',
			'build',
			'prune'
		]);
		const start = calls.find((c) => c.op === 'pm2.start')!.params as {
			env: Record<string, string>;
			interpreter: string;
			user: string;
		};
		// the app's run mode reaches the process (and the install/build steps through the runner)
		expect(start.env).toEqual({
			// the app's own Node first: a start script may run `next start` and the like
			PATH: '/opt:/opt/atc-server/current/install/pm-bin:/usr/local/bin:/usr/bin:/bin',
			NODE_ENV: 'development',
			PORT: '4000',
			A: '1'
		});
		expect(start).toMatchObject({ interpreter: '/opt/node', user: 'app-shop' });
		expect(getApp('shop', db)!.currentRelease).toBe('/srv/apps/shop/releases/20261214-150000');
		const [dep] = listDeploys('shop', 5, db);
		expect(dep).toMatchObject({ status: 'ok', commit: 'abc123', kind: 'git', actor: 'admin' });
		expect(dep.log).toContain('[install] ran install');
		expect(lines.at(-1)).toBe('== done');
	});
	it(
		'rolls back to the previous release when the health check fails',
		{ timeout: 15_000 },
		async () => {
			const db = testDb();
			createApp(
				appInput.parse({
					name: 'Shop',
					source: { kind: 'archive' },
					script: 'index.js',
					healthTimeoutMs: 5000,
					healthPath: '/health'
				}),
				db
			);
			setCurrentRelease('shop', '/srv/apps/shop/releases/old', db);
			const { agent, calls } = fakeAgent();
			const out = await runDeploy(
				getApp('shop', db)!,
				{ kind: 'archive', actor: 'admin', archivePath: '/srv/apps/shop/uploads/a.zip' },
				{
					agent,
					db,
					fetch: upAfterStarts(calls, 2),
					now,
					arch: 'x64',
					nodeExec: '/opt/node',
					settleMs: 0
				}
			);
			expect(out.status).toBe('rolled_back');
			expect(out.error).toContain('health check failed');
			const links = calls
				.filter((c) => c.op === 'job.runSteps')
				.map(
					(c) =>
						(c.params as { steps: { name: string; args: string[] }[] }).steps.find(
							(s) => s.name === 'link'
						)?.args[1]
				)
				.filter(Boolean);
			expect(links).toEqual([
				'/srv/apps/shop/releases/20261214-150000',
				'/srv/apps/shop/releases/old'
			]);
			expect(calls.filter((c) => c.op === 'pm2.start')).toHaveLength(2);
			expect(getApp('shop', db)!.currentRelease).toBe('/srv/apps/shop/releases/old');
			expect(listDeploys('shop', 5, db)[0]).toMatchObject({ status: 'rolled_back' });
		}
	);
	// the version a repository asks for may not be on the server yet
	it('downloads the Node version of the app before the deploy when it is missing', async () => {
		const db = testDb();
		const row = createApp(
			appInput.parse({
				name: 'Api',
				source: { kind: 'git', url: 'git@github.com:acme/api.git', branch: 'main' },
				script: 'index.js',
				nodeVersion: 'v22.11.0'
			}),
			db
		);
		const bin = '/opt/atc-server/runtimes/node-v22.11.0-linux-x64/bin/node';
		const { agent, calls } = fakeAgent({ missing: bin });
		const out = await runDeploy(
			row,
			{ kind: 'git', actor: 'admin' },
			{ agent, db, fetch: okFetch, now, arch: 'x64', nodeExec: '/opt/node', settleMs: 0 }
		);
		expect(out.status).toBe('ok');
		const ops = calls.map((c) => c.op);
		expect(ops.indexOf('runtime.install')).toBeGreaterThan(-1);
		expect(ops.indexOf('runtime.install')).toBeLessThan(ops.indexOf('job.runSteps'));
		expect(calls.find((c) => c.op === 'runtime.install')?.params).toEqual({ version: 'v22.11.0' });
		// installed: the next deploy does not download it again
		const again = fakeAgent();
		await runDeploy(
			row,
			{ kind: 'git', actor: 'admin' },
			{
				agent: again.agent,
				db,
				fetch: okFetch,
				now,
				arch: 'x64',
				nodeExec: '/opt/node',
				settleMs: 0
			}
		);
		expect(again.calls.some((c) => c.op === 'runtime.install')).toBe(false);
	});

	it('links shared paths into the release before switching to it', async () => {
		const db = testDb();
		const row = createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'git@github.com:acme/shop.git', branch: 'main' },
				script: 'index.js',
				sharedPaths: ['uploads', 'prisma/app.db']
			}),
			db
		);
		const { agent, calls } = fakeAgent();
		const out = await runDeploy(
			row,
			{ kind: 'git', actor: 'admin' },
			{ agent, db, fetch: okFetch, now, arch: 'x64', nodeExec: '/opt/node', settleMs: 0 }
		);
		expect(out.status).toBe('ok');
		const runs = calls
			.filter((c) => c.op === 'job.runSteps')
			.map((c) => (c.params as { steps: { name: string; args: string[] }[] }).steps);
		expect(runs.map((r) => r[0].name)).toEqual([
			'clone',
			'submodules',
			'inspect',
			'shared',
			'env-file',
			'install',
			'link',
			'prune'
		]);
		const script = runs[3][0].args[1];
		expect(script).toContain('for p in "$@"; do');
		expect(runs[3][0].args.slice(3)).toEqual(['uploads', 'prisma/app.db']);
		expect(script).toContain("dir='/srv/apps/shop'; rel=");
		expect(script).toContain('mode=fresh');
		expect(script).toContain('ln -sfn "$s" "$r"');
	});
	// regression: every release was treated as freshly fetched; going back to one that held the
	// app's own files removed them whenever shared/ had the path
	it('tells the script whose copy counts: a fetched release, the running one, one gone back to', async () => {
		const db = testDb();
		const row = createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'git@github.com:acme/shop.git', branch: 'main' },
				script: 'index.js',
				sharedPaths: ['uploads']
			}),
			db
		);
		const { agent, calls } = fakeAgent();
		const at = (iso: string) => ({
			agent,
			db,
			fetch: okFetch,
			now: () => new Date(iso),
			arch: 'x64' as const,
			nodeExec: '/opt/node',
			settleMs: 0
		});
		const scripts = () =>
			calls
				.filter((c) => c.op === 'job.runSteps')
				.flatMap((c) => (c.params as { steps: { name: string; args: string[] }[] }).steps)
				.filter((step) => step.name === 'shared')
				.map((step) => step.args[1]);
		const first = await runDeploy(row, { kind: 'git', actor: 'a' }, at('2026-12-14T15:00:00Z'));
		const second = await runDeploy(
			getApp(row.id, db)!,
			{ kind: 'git', actor: 'a' },
			at('2026-12-14T16:00:00Z')
		);
		await runDeploy(
			getApp(row.id, db)!,
			{ kind: 'rollback', actor: 'a', releaseDir: first.releaseDir! },
			at('2026-12-14T17:00:00Z')
		);
		const [one, two, back] = scripts();
		// nothing runs yet: nothing to leave behind
		expect(one).toContain("mode=fresh; live=''");
		// the running release is looked at: what it holds of its own would be left behind
		expect(two).toContain(`mode=fresh; live='${first.releaseDir}'`);
		expect(two).toContain(`keep="$dir/shared/.replaced/"'${second.releaseDir!.split('/').pop()}'`);
		// going back: the old release may hold the app's files; the one that is left is named too
		expect(back).toContain(`rel='${first.releaseDir}'; mode=back; live='${second.releaseDir}'`);
	});
	it('clones an account repository with its token, out of reach of the app user', async () => {
		const db = testDb();
		const now2 = now().toISOString();
		db.insert(gitAccount)
			.values({
				id: 'acme',
				provider: 'github',
				login: 'acme',
				tokenEnc: encryptSecret('ghp_secret'),
				tokenKind: 'pat',
				scopes: 'repo',
				status: 'ok',
				createdAt: now2,
				updatedAt: now2
			})
			.run();
		const url = 'git@github.com:acme/shop.git';
		const row = createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url, branch: 'main', accountId: 'acme', repo: 'acme/shop' },
				script: 'index.js'
			}),
			db
		);
		const { agent, calls } = fakeAgent();
		const lines: string[] = [];
		const out = await runDeploy(
			row,
			{ kind: 'git', actor: 'admin', emit: (l) => lines.push(l) },
			{ agent, db, fetch: okFetch, now, arch: 'x64', nodeExec: '/opt/node', settleMs: 0 }
		);
		expect(out).toMatchObject({ status: 'ok', commit: 'abc123' });
		type Run = {
			user: string;
			cwd: string;
			env: Record<string, string>;
			steps: { name: string; args: string[] }[];
		};
		const runs = calls.filter((c) => c.op === 'job.runSteps').map((c) => c.params as Run);
		const token = Buffer.from('x-access-token:ghp_secret').toString('base64');
		const holders = runs.filter((r) => JSON.stringify(r).includes(token));
		expect(holders).toHaveLength(1);
		// neither the app's account nor the panel's, which may talk to the root agent
		expect(holders[0].user).toBe('atc-git');
		expect(JSON.stringify(holders[0].steps)).not.toContain(token);
		expect(holders[0].env).toMatchObject({ GIT_CONFIG_GLOBAL: '/dev/null', HOME: '/nonexistent' });
		// it works in a directory of its own; the app user clones from there
		expect(holders[0].cwd).toBe('/srv/atc-git/shop');
		const clone = runs.find((r) => r.steps[0].name === 'clone')!;
		expect(clone).toMatchObject({
			user: 'app-shop',
			// regression: the clone smudged files in Git LFS through the mirror's address, which git-lfs
			// refused; they are copied out of the mirror afterwards
			env: {
				GIT_CONFIG_GLOBAL: '/srv/atc-git/shop/gitconfig',
				GIT_LFS_SKIP_SMUDGE: '1',
				ATC_LFS_STORE: '/srv/atc-git/shop/repo.git/lfs'
			}
		});
		expect(clone.steps[0].args).toContain('https://github.com/acme/shop.git');
		expect(lines.join()).not.toContain(token);
	});
	it('gives the recipe steps the variables of the app', async () => {
		const db = testDb();
		const row = createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'https://github.com/acme/shop', branch: 'main' },
				script: 'index.js',
				env: { SESSION_SECRET: 's3cret' }
			}),
			db
		);
		const { agent, calls } = fakeAgent();
		const deps = {
			agent,
			db,
			fetch: okFetch,
			now,
			arch: 'x64',
			nodeExec: '/opt/node',
			settleMs: 0
		} as const;
		const recipeEnv = () =>
			calls
				.filter((c) => c.op === 'job.runSteps')
				.map((c) => c.params as { steps: { name: string }[]; env: Record<string, string> })
				.filter((p) => p.steps.some((s) => s.name === 'build'))
				.map((p) => p.env.SESSION_SECRET);
		await runDeploy(row, { kind: 'git', actor: 'admin' }, deps);
		expect(recipeEnv()).toEqual(['s3cret']);
		const archivePath = '/srv/apps/shop/uploads/a.zip';
		await runDeploy(row, { kind: 'archive', actor: 'admin', archivePath }, deps);
		expect(recipeEnv()).toEqual(['s3cret', 's3cret']);
	});
	// the user asked: a deploy that is not meant to start the app links the release and stops there
	it('leaves the app as it is when start after deploy is off', async () => {
		const db = testDb();
		const row = createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'https://github.com/acme/shop', branch: 'main' },
				script: 'index.js'
			}),
			db
		);
		const deps = { db, fetch: okFetch, now, arch: 'x64', nodeExec: '/opt/node', settleMs: 0 };
		const first = fakeAgent();
		await runDeploy(row, { kind: 'git', actor: 'admin' }, { ...deps, agent: first.agent });
		expect(first.calls.some((c) => c.op === 'pm2.start')).toBe(true);
		expect(lastStartedWith('shop', db)).toBe('index.js');

		setStartAfterDeploy('shop', false, db);
		const off = fakeAgent();
		const out = await runDeploy(
			getApp('shop', db)!,
			{ kind: 'git', actor: 'admin' },
			{ ...deps, agent: off.agent }
		);
		expect(out.status).toBe('ok');
		expect(off.calls.some((c) => c.op === 'pm2.start')).toBe(false);
		expect(getApp('shop', db)!.currentRelease).toBe(out.releaseDir);
		// what the page shows comes from the last deploy that started something
		expect(lastStartedWith('shop', db)).toBe('index.js');
	});
	// regression: "restart" was a plain pm2 restart, so variables saved on the Environment tab never
	// reached the process until the next deploy
	it('a restart starts the current release with the saved environment', async () => {
		const db = testDb();
		const row = createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'https://github.com/acme/shop', branch: 'main' },
				script: 'index.js',
				env: { A: '1' }
			}),
			db
		);
		await expect(restartCurrent(row, { agent: fakeAgent().agent, db })).rejects.toThrow(
			'no release'
		);
		setCurrentRelease('shop', '/srv/apps/shop/releases/r1', db);
		const saved = getApp('shop', db)!;
		updateApp(
			'shop',
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'https://github.com/acme/shop', branch: 'main' },
				script: 'index.js',
				port: saved.port,
				env: { A: '2', B: 'new' }
			}),
			db
		);
		const { agent, calls } = fakeAgent();
		const names = await restartCurrent(getApp('shop', db)!, {
			agent,
			db,
			arch: 'x64',
			nodeExec: '/opt/node'
		});
		expect(names).toEqual(['app-shop']);
		const start = calls.find((c) => c.op === 'pm2.start')!.params as {
			env: Record<string, string>;
			replace: boolean;
		};
		expect(start.env).toMatchObject({ A: '2', B: 'new', PORT: String(saved.port) });
		expect(start.replace).toBe(true);
		expect(calls.some((c) => c.op === 'pm2.save')).toBe(true);
		// regression: a variable that was deleted came back out of the file of the release
		const wrote = calls.find((c) => JSON.stringify(c.params).includes(ENV_KEYS_VAR))!;
		expect(calls.indexOf(wrote)).toBeLessThan(calls.findIndex((c) => c.op === 'pm2.start'));
		expect(wrote.params).toMatchObject({
			env: { [ENV_KEYS_VAR]: 'A,B' },
			steps: [{ cwd: '/srv/apps/shop/releases/r1' }]
		});
	});
});
