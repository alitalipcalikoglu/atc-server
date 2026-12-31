// A deploy that fails or is stopped: what it leaves, and how it goes back.
import * as m from '#lib/paraglide/messages.js';
import { fakeAgent, okFetch } from './deploy-testing.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { describe, expect, it } from 'vitest';
import {
	createApp,
	getApp,
	setBackupBeforeDeploy,
	setCurrentRelease
} from '#lib/server/apps/apps.js';
import { appInput } from '#lib/server/apps/app-input.js';
import { listDeploys } from '#lib/server/apps/deploy-records.js';
import { buildRetry } from '#lib/server/apps/deploy-steps.js';
import { runDeploy } from '#lib/server/apps/deploy.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { testDb } from '#lib/server/db/db-testing.js';

describe('a deploy that fails', () => {
	// a failed build is tried again after a pause; here without waiting
	buildRetry.ms = 0;
	const now = () => new Date('2026-12-14T15:00:00Z');

	// regression: an agent that restarted right after the switch made the start and the going
	// back fail alike; the deploy closed as failed and nothing put the app right afterwards
	it('leaves a note when it cannot go back because the agent went away', async () => {
		const db = testDb();
		const row = createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'git@github.com:acme/shop.git', branch: 'main' },
				script: 'index.js'
			}),
			db
		);
		const { agent } = fakeAgent();
		const d = (iso: string, a: AgentLike) => ({
			agent: a,
			db,
			fetch: okFetch,
			now: () => new Date(iso),
			arch: 'x64' as const,
			nodeExec: '/opt/node',
			settleMs: 0
		});
		const first = await runDeploy(
			row,
			{ kind: 'git', actor: 'a' },
			d('2026-12-14T15:00:00Z', agent)
		);
		expect(first.status).toBe('ok');
		// the second deploy: the agent is gone from the moment the link has moved
		let gone = false;
		const leaving: AgentLike = {
			call: ((op: string, params: { steps?: { name: string }[] }, o?: unknown) => {
				if (gone) return Promise.reject(new AgentError('internal', 'agent connection closed'));
				const r = (agent.call as (...a: unknown[]) => Promise<unknown>)(op, params, o);
				if (op === 'job.runSteps' && params.steps?.some((s) => s.name === 'swap')) gone = true;
				return r;
			}) as never
		};
		const second = await runDeploy(
			getApp(row.id, db)!,
			{ kind: 'git', actor: 'a' },
			d('2026-12-14T16:00:00Z', leaving)
		);
		expect(second.status).toBe('failed');
		expect(second.unfinished).toEqual({
			releaseDir: '/srv/apps/shop/releases/20261214-160000',
			previous: first.releaseDir,
			wasRunning: true
		});
		// a deploy that fails with the agent there goes back by itself and leaves no note
		const third = await runDeploy(
			getApp(row.id, db)!,
			{ kind: 'git', actor: 'a' },
			d('2026-12-14T17:00:00Z', fakeAgent({ stepFail: 'build' }).agent)
		);
		expect(third.unfinished).toBeUndefined();
	});

	// regression: every failed build ran three times, a type error as much as a host that
	// did not answer
	it('tries a build again for a host that did not answer, not for an error in the code', async () => {
		const builds = async (line: string) => {
			const db = testDb();
			const row = createApp(
				appInput.parse({
					name: 'Shop',
					source: { kind: 'git', url: 'git@github.com:acme/shop.git', branch: 'main' },
					script: 'index.js'
				}),
				db
			);
			const { agent, calls } = fakeAgent({ stepFail: 'build', says: { build: [line] } });
			const out = await runDeploy(
				row,
				{ kind: 'git', actor: 'admin' },
				{ agent, db, fetch: okFetch, now, arch: 'x64', nodeExec: '/opt/node', settleMs: 0 }
			);
			expect(out.status).toBe('failed');
			return calls
				.filter((c) => c.op === 'job.runSteps')
				.flatMap((c) => (c.params as { steps: { name: string }[] }).steps)
				.filter((step) => step.name === 'build').length;
		};
		expect(await builds("src/cart.ts(3,1): error TS2322: Type 'string' is not assignable")).toBe(1);
		expect(await builds("Error: Cannot find module 'left-pad'")).toBe(1);
		expect(await builds('FATAL ERROR: Reached heap limit - JavaScript heap out of memory')).toBe(1);
		expect(await builds('request to https://fonts.example/x failed, reason: ETIMEDOUT')).toBe(3);
		// nothing the panel knows: tried again, as before
		expect(await builds('the build tool exited')).toBe(3);
	});

	it('records the commit of a deploy that failed after the clone', async () => {
		const db = testDb();
		const row = createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'git@github.com:acme/shop.git', branch: 'main' },
				script: 'index.js'
			}),
			db
		);
		const { agent } = fakeAgent({ stepFail: 'submodules' });
		const out = await runDeploy(
			row,
			{ kind: 'git', actor: 'admin' },
			{ agent, db, fetch: okFetch, now, arch: 'x64', nodeExec: '/opt/node', settleMs: 0 }
		);
		expect(out).toMatchObject({ status: 'failed', commit: 'abc123' });
	});
	it('says which path holds the files when the shared step refuses, and touches nothing', async () => {
		const db = testDb();
		const row = createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'git@github.com:acme/shop.git', branch: 'main' },
				script: 'index.js',
				sharedPaths: ['uploads', 'data']
			}),
			db
		);
		const first = fakeAgent();
		const live = await runDeploy(
			row,
			{ kind: 'git', actor: 'a' },
			{
				agent: first.agent,
				db,
				fetch: okFetch,
				now,
				arch: 'x64',
				nodeExec: '/opt/node',
				settleMs: 0
			}
		);
		expect(live.status).toBe('ok');
		const { agent, calls } = fakeAgent({
			stepFail: 'shared',
			says: {
				shared: [
					'!! uploads: the running release holds files of its own here, not the kept copy',
					'!! make these paths persistent on the overview of the app first; nothing was changed'
				]
			}
		});
		const out = await runDeploy(
			getApp(row.id, db)!,
			{ kind: 'git', actor: 'a' },
			{
				agent,
				db,
				fetch: okFetch,
				now: () => new Date('2026-12-14T16:00:00Z'),
				arch: 'x64',
				nodeExec: '/opt/node',
				settleMs: 0
			}
		);
		expect(out.status).toBe('failed');
		expect(out.error).toBe(
			'uploads: files of the app are still inside the running release; make the path persistent on the overview of the app first, then deploy again'
		);
		expect(calls.some((c) => c.op === 'pm2.start')).toBe(false);
		expect(getApp(row.id, db)!.currentRelease).toBe(live.releaseDir);
		// any other failure of the step keeps its own words
		const other = fakeAgent({ stepFail: 'shared' });
		const plain = await runDeploy(
			getApp(row.id, db)!,
			{ kind: 'git', actor: 'a' },
			{
				agent: other.agent,
				db,
				fetch: okFetch,
				now: () => new Date('2026-12-14T17:00:00Z'),
				arch: 'x64',
				nodeExec: '/opt/node',
				settleMs: 0
			}
		);
		expect(plain.error).toBe(m.deploy_error_step({ step: 'shared' }));
	});

	it('fails the deploy and rolls back when the process dies right after start', async () => {
		const db = testDb();
		createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'archive' },
				script: 'index.js',
				healthPath: null
			}),
			db
		);
		setCurrentRelease('shop', '/srv/apps/shop/releases/old', db);
		const { agent, calls } = fakeAgent({ crash: true });
		const lines: string[] = [];
		const out = await runDeploy(
			getApp('shop', db)!,
			{
				kind: 'archive',
				actor: 'admin',
				archivePath: '/srv/apps/shop/uploads/a.zip',
				emit: (l) => lines.push(l)
			},
			{ agent, db, fetch: okFetch, now, arch: 'x64', nodeExec: '/opt/node', settleMs: 0 }
		);
		expect(out.status).toBe('rolled_back');
		expect(out.error).toBe(m.deploy_error_restarts({ name: 'app-shop', count: 16 }));
		expect(lines).toContain("[app-shop] Error: Cannot find module '.prisma/client'");
		// never the errors of an earlier start
		expect(calls.find((c) => c.op === 'pm2.logs')!.params).toMatchObject({ sinceStart: true });
		expect(calls.filter((c) => c.op === 'pm2.start')).toHaveLength(2);
		expect(getApp('shop', db)!.currentRelease).toBe('/srv/apps/shop/releases/old');
	});
	// regression: a question to pm2 that stayed without an answer, and a process pm2 did not
	// have at all, both passed the check; without a health path the deploy was "ok" on no evidence
	it.each([
		[
			'pm2 does not say',
			new Error('timeout'),
			/the state of process app-shop could not be read: timeout/
		],
		['pm2 has no such process', { processes: [] }, m.deploy_error_no_process({ name: 'app-shop' })]
	])('does not call a deploy good when %s', async (_case, answer, why) => {
		const db = testDb();
		createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'archive' },
				script: 'index.js',
				healthPath: null
			}),
			db
		);
		const { agent, calls } = fakeAgent();
		const real = agent.call.bind(agent);
		agent.call = ((op: string, params: unknown, o?: unknown) =>
			op === 'pm2.describe'
				? (calls.push({ op, params }),
					answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer))
				: (real as (...a: unknown[]) => Promise<unknown>)(op, params, o)) as typeof agent.call;
		const out = await runDeploy(
			getApp('shop', db)!,
			{ kind: 'archive', actor: 'admin', archivePath: '/srv/apps/shop/uploads/a.zip' },
			{ agent, db, fetch: okFetch, now, arch: 'x64', nodeExec: '/opt/node', settleMs: 0 }
		);
		expect(out.status).toBe('failed');
		expect(out.error).toMatch(why);
		// asked again before anything was concluded from the silence
		if (answer instanceof Error)
			expect(calls.filter((c) => c.op === 'pm2.describe')).toHaveLength(3);
	});

	// regression: a process the new release no longer has stayed in pm2 when its removal
	// failed, running the old code on, under a log line that said "removing" and a deploy "ok"
	it('fails when a process the release no longer has cannot be removed', async () => {
		const db = testDb();
		createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'archive' },
				script: 'index.js',
				healthPath: null
			}),
			db
		);
		const { agent } = fakeAgent({ running: ['app-shop', 'app-shop:worker'] });
		const real = agent.call.bind(agent);
		agent.call = ((op: string, params: { name?: string }, o?: unknown) =>
			op === 'pm2.action' && params.name === 'app-shop:worker'
				? Promise.reject(new Error('pm2 daemon is busy'))
				: (real as (...a: unknown[]) => Promise<unknown>)(op, params, o)) as typeof agent.call;
		const lines: string[] = [];
		const out = await runDeploy(
			getApp('shop', db)!,
			{
				kind: 'archive',
				actor: 'admin',
				archivePath: '/srv/apps/shop/uploads/a.zip',
				emit: (l) => lines.push(l)
			},
			{ agent, db, fetch: okFetch, now, arch: 'x64', nodeExec: '/opt/node', settleMs: 0 }
		);
		expect(lines).toContain('-- removing app-shop:worker');
		expect(out.status).not.toBe('ok');
		expect(out.error).toContain('process app-shop:worker was not removed: pm2 daemon is busy');
	});

	// regression: going back only switched and started the previous release; it counted as rolled
	// back even when that one did not answer either
	it('says the deploy failed when the release gone back to does not come back healthy', async () => {
		const db = testDb();
		createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'archive' },
				script: 'index.js',
				healthPath: null
			}),
			db
		);
		setCurrentRelease('shop', '/srv/apps/shop/releases/old', db);
		const { agent } = fakeAgent({ crash: 'both' });
		const lines: string[] = [];
		const out = await runDeploy(
			getApp('shop', db)!,
			{
				kind: 'archive',
				actor: 'admin',
				archivePath: '/srv/apps/shop/uploads/a.zip',
				emit: (l) => lines.push(l)
			},
			{ agent, db, fetch: okFetch, now, arch: 'x64', nodeExec: '/opt/node', settleMs: 0 }
		);
		expect(out.status).toBe('failed');
		expect(out.error).toContain('the previous release did not come back healthy either');
		expect(lines.some((l) => l.startsWith('!! rollback failed'))).toBe(true);
		expect(listDeploys('shop', 5, db)[0]).toMatchObject({ status: 'failed' });
	});
	it('fails without rollback when a recipe step fails on the first deploy', async () => {
		const db = testDb();
		const row = createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'https://github.com/acme/shop', branch: 'main' },
				script: 'index.js'
			}),
			db
		);
		const { agent, calls } = fakeAgent({ stepFail: 'build' });
		const out = await runDeploy(
			row,
			{ kind: 'git', actor: 'admin' },
			{ agent, db, fetch: okFetch, now, arch: 'x64', nodeExec: '/opt/node', settleMs: 0 }
		);
		expect(out.status).toBe('failed');
		expect(out.error).toBe(m.deploy_error_step({ step: 'build' }));
		expect(calls.some((c) => c.op === 'pm2.start')).toBe(false);
		expect(getApp('shop', db)!.currentRelease).toBeNull();
		// what was fetched for it goes as well
		expect(calls.find((c) => c.op === 'fs.delete')?.params).toMatchObject({
			paths: ['/srv/apps/shop/releases/20261214-150000']
		});
	});
	// regression: a build that failed "rolled back", which restarted the live app for nothing (and
	// started one that was stopped)
	it('does not touch the live release when a deploy fails before the switch', async () => {
		const db = testDb();
		createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'https://github.com/acme/shop', branch: 'main' },
				script: 'index.js'
			}),
			db
		);
		setCurrentRelease('shop', '/srv/apps/shop/releases/old', db);
		const { agent, calls } = fakeAgent({ stepFail: 'build' });
		const out = await runDeploy(
			getApp('shop', db)!,
			{ kind: 'git', actor: 'admin' },
			{ agent, db, fetch: okFetch, now, arch: 'x64', nodeExec: '/opt/node', settleMs: 0 }
		);
		expect(out.status).toBe('failed');
		expect(calls.some((c) => c.op === 'pm2.start' || c.op === 'pm2.action')).toBe(false);
		expect(JSON.stringify(calls)).not.toContain('"switch"');
		expect(listDeploys('shop', 1, db)[0].switchedAt).toBeNull();
	});
	it('ends as stopped when the user stops it, and leaves the live release alone', async () => {
		const db = testDb();
		createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'https://github.com/acme/shop', branch: 'main' },
				script: 'index.js'
			}),
			db
		);
		setCurrentRelease('shop', '/srv/apps/shop/releases/old', db);
		const stop = new AbortController();
		const { agent, calls } = fakeAgent();
		const out = await runDeploy(
			getApp('shop', db)!,
			{
				kind: 'git',
				actor: 'admin',
				signal: stop.signal,
				emit: (l) => l.includes('ran build') && stop.abort()
			},
			{ agent, db, fetch: okFetch, now, arch: 'x64', nodeExec: '/opt/node', settleMs: 0 }
		);
		expect(out.status).toBe('cancelled');
		expect(calls.some((c) => c.op === 'pm2.start')).toBe(false);
		expect(getApp('shop', db)!.currentRelease).toBe('/srv/apps/shop/releases/old');
	});
	it('saves the databases before the steps and stops there when that fails', async () => {
		const db = testDb();
		createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'https://github.com/acme/shop', branch: 'main' },
				script: 'index.js'
			}),
			db
		);
		setBackupBeforeDeploy('shop', true, db);
		const deps = { db, fetch: okFetch, now, arch: 'x64', nodeExec: '/opt/node', settleMs: 0 };
		const saved = { dumps: [{ database: 'd', name: 'D' }], files: [], folder: null };
		const good = fakeAgent();
		await runDeploy(
			getApp('shop', db)!,
			{ kind: 'git', actor: 'admin' },
			{ ...deps, agent: good.agent, saveDatabases: () => Promise.resolve(saved) }
		);
		expect(JSON.parse(listDeploys('shop', 1, db)[0].dbChange!)).toEqual({ steps: [], ...saved });
		const bad = fakeAgent();
		const out = await runDeploy(
			getApp('shop', db)!,
			{ kind: 'git', actor: 'admin' },
			{
				...deps,
				agent: bad.agent,
				saveDatabases: () => Promise.reject(new Error('dump exited with 1'))
			}
		);
		expect(out).toMatchObject({ status: 'failed', error: 'dump exited with 1' });
		expect(JSON.stringify(bad.calls)).not.toContain('"install"');
	});
});
