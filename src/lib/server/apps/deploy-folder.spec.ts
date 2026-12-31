// An app in a folder of its repository, and a release that is gone from the disk.
import { fakeAgent, okFetch } from './deploy-testing.js';
import { describe, expect, it } from 'vitest';
import { createApp, currentRoot, getApp, updateApp } from '#lib/server/apps/apps.js';
import { appInput } from '#lib/server/apps/app-input.js';
import { listDeploys } from '#lib/server/apps/deploy-records.js';
import { refusedDeploy } from '#lib/server/apps/deploy-release.js';
import { runDeploy } from '#lib/server/apps/deploy.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import type { Db } from '#lib/server/db/index.js';
import { testDb } from '#lib/server/db/db-testing.js';

describe('an app in a folder of its repository', () => {
	const deps = (db: Db, agent: AgentLike, at: string) => ({
		agent,
		db,
		fetch: okFetch,
		now: () => new Date(at),
		arch: 'x64' as const,
		nodeExec: '/opt/node',
		settleMs: 0
	});
	const make = (db: Db, extra: object) =>
		createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'https://git.test:8443/acme/shop.git', branch: 'main' },
				rootDir: 'apps/web',
				sharedPaths: ['uploads'],
				...extra
			}),
			db
		);
	const started = (calls: { op: string; params: unknown }[]) =>
		calls.filter((c) => c.op === 'pm2.start').at(-1)!.params as {
			cwd: string;
			script: string;
			args: string[];
			interpreter: string;
			env: Record<string, string>;
		};

	it('builds and starts there; an old release keeps the folder it was made with', async () => {
		const db = testDb();
		const row = make(db, { script: 'index.js' });
		const { agent, calls } = fakeAgent();
		const first = await runDeploy(
			row,
			{ kind: 'git', actor: 'a' },
			deps(db, agent, '2026-12-14T15:00:00Z')
		);
		expect(first.status).toBe('ok');
		const steps = calls
			.filter((c) => c.op === 'job.runSteps')
			.flatMap(
				(c) => (c.params as { steps: { name: string; cwd?: string; args: string[] }[] }).steps
			);
		expect(steps.find((s) => s.name === 'build')?.cwd).toBe(`${first.releaseDir}/apps/web`);
		expect(steps.find((s) => s.name === 'shared')?.args[1]).toContain(
			`rel='${first.releaseDir}/apps/web'; mode=fresh`
		);
		expect(started(calls)).toMatchObject({
			cwd: '/srv/apps/shop/current/apps/web',
			script: '/srv/apps/shop/current/apps/web/index.js'
		});

		updateApp(
			row.id,
			{ ...appInput.parse({ name: 'Shop', source: { kind: 'archive' } }), script: 'index.js' },
			db
		);
		expect(currentRoot(getApp(row.id, db)!, db)).toBe(`${first.releaseDir}/apps/web`);
		await runDeploy(
			getApp(row.id, db)!,
			{ kind: 'rollback', actor: 'a', releaseDir: first.releaseDir! },
			deps(db, agent, '2026-12-14T16:00:00Z')
		);
		expect(started(calls).cwd).toBe('/srv/apps/shop/current/apps/web');
	});

	it('says which folder is missing and leaves the live release alone', async () => {
		const db = testDb();
		const row = make(db, { script: 'index.js' });
		const { agent, calls } = fakeAgent({
			missing: '/srv/apps/shop/releases/20261214-150000/apps/web'
		});
		const out = await runDeploy(
			row,
			{ kind: 'git', actor: 'a' },
			deps(db, agent, '2026-12-14T15:00:00Z')
		);
		expect(out).toMatchObject({ status: 'failed' });
		expect(out.error).toContain('"apps/web"');
		expect(calls.some((c) => c.op === 'pm2.start')).toBe(false);
	});

	it('starts with a command, through a shell, with the tools of the project', async () => {
		const db = testDb();
		const row = make(db, { startCommand: 'python3 app.py --port "$PORT"' });
		const { agent, calls } = fakeAgent();
		await runDeploy(row, { kind: 'git', actor: 'a' }, deps(db, agent, '2026-12-14T15:00:00Z'));
		const s = started(calls);
		expect(s).toMatchObject({
			script: '/bin/bash',
			interpreter: 'none',
			args: ['-c', 'python3 app.py --port "$PORT"']
		});
		expect(s.env.PATH.split(':')[0]).toBe('/srv/apps/shop/current/apps/web/node_modules/.bin');
	});

	it('publishes a folder of the build', async () => {
		const db = testDb();
		const row = make(db, { staticDir: 'docs/out' });
		const { agent, calls } = fakeAgent();
		await runDeploy(row, { kind: 'git', actor: 'a' }, deps(db, agent, '2026-12-14T15:00:00Z'));
		expect(started(calls)).toMatchObject({ args: ['docs/out'] });
		expect(started(calls).script).toMatch(/static-server\.mjs$/);
		const none = fakeAgent({
			missing: '/srv/apps/shop/releases/20261214-160000/apps/web/docs/out'
		});
		const out = await runDeploy(
			getApp(row.id, db)!,
			{ kind: 'git', actor: 'a' },
			deps(db, none.agent, '2026-12-14T16:00:00Z')
		);
		expect(out).toMatchObject({ status: 'rolled_back' });
		expect(out.error).toContain('"docs/out"');
	});
});

// regression: going back to a release whose folder the pruning had removed made the folder
// anew, switched to it and replaced the running process before anything failed
describe('a release that is no longer on the disk', () => {
	it('is refused before anything is touched', async () => {
		const gone = '/srv/apps/shop/releases/20261201-000000';
		const { agent, calls } = fakeAgent({ missing: gone });
		const db = testDb();
		const begin = (opts: { kind: 'git' | 'rollback'; releaseDir?: string }) =>
			refusedDeploy(
				{ kind: 'app', id: 'shop', dir: '/srv/apps/shop' },
				{ ...opts, actor: 'auto' },
				{ agent, db, now: () => new Date('2026-12-14T15:00:00Z') }
			);
		const refused = await begin({ kind: 'rollback', releaseDir: gone });
		expect(refused).toMatchObject({ status: 'failed', releaseDir: null });
		expect(refused?.error).toContain('no longer on the disk');
		expect(calls.map((c) => c.op)).toEqual(['fs.stat']);
		// regression: it was in no history and told to nobody
		const [row] = listDeploys('shop', 5, db);
		expect(row).toMatchObject({ id: refused?.id, status: 'failed', actor: 'auto' });
		expect(row?.finishedAt).toBeTruthy();
		// a new release has no folder yet, and one that is there passes
		expect(await begin({ kind: 'git' })).toBeNull();
		expect(await begin({ kind: 'rollback', releaseDir: `${gone}-other` })).toBeNull();
	});
});
