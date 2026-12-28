import * as m from '#lib/paraglide/messages.js';
import { describe, expect, it } from 'vitest';
import { listDeploys } from '#lib/server/apps/deploy-records.js';
import { createSite, getSite, siteInput } from '#lib/server/sites/sites.js';
import { gitAccount } from '#lib/server/db/schema.js';
import { encryptSecret } from '#lib/server/crypto.js';
import {
	currentSiteRelease,
	runSiteDeploy,
	setSiteSource,
	settleCutSiteDeploys,
	siteSource
} from './site-deploy.js';
import { interruptOnBoot } from '#lib/server/platform/job-store.js';
import { deploy } from '#lib/server/db/schema.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { testDb } from '#lib/server/db/db-testing.js';

function fakeAgent(
	failStep?: string,
	links: { path: string; target: string }[] = [],
	/** Folders of the release that are links. */
	linked: Record<string, string> = {}
) {
	const calls: { op: string; params: Record<string, unknown> }[] = [];
	const agent: AgentLike = {
		call: ((
			op: string,
			params: Record<string, unknown>,
			o?: { onEvent?: (e: string, d: unknown) => void }
		) => {
			calls.push({ op, params });
			if (op === 'job.runSteps') {
				let ok = true;
				const steps = (params.steps as { name: string }[]).map((s) => {
					if (!ok) return { name: s.name, code: null, ms: 0, status: 'skipped' };
					o?.onEvent?.('log', {
						step: s.name,
						stream: 'out',
						line: s.name === 'commit' ? 'deadbeef' : `ran ${s.name}`
					});
					const failed = s.name === failStep;
					if (failed) ok = false;
					return { name: s.name, code: failed ? 1 : 0, ms: 1, status: failed ? 'failed' : 'ok' };
				});
				return Promise.resolve({ ok, steps });
			}
			if (op === 'fs.stat') return Promise.resolve({ type: 'dir' });
			if (op === 'fs.realpath')
				return Promise.resolve({
					paths: (params.paths as string[]).map((p) => linked[p.split('/').at(-1)!] ?? p)
				});
			if (op === 'fs.strayLinks') return Promise.resolve({ links });
			if (op === 'fs.extract') return Promise.resolve({ ok: true, entries: 2, bytes: 5 });
			return Promise.resolve({ ok: true });
		}) as AgentLike['call']
	};
	return { agent, calls };
}
const now = () => new Date('2026-12-14T16:00:00Z');

describe('static site deploys', () => {
	it('clones as the caddy user, switches current and records the release', async () => {
		const db = testDb();
		const row = createSite(
			siteInput.parse({ name: 'Blog', domains: 'blog.test', kind: 'static' }),
			db
		);
		setSiteSource('blog', { kind: 'git', url: 'git@github.com:acme/blog.git', branch: 'main' }, db);
		expect(
			siteSource({
				source: JSON.stringify({ kind: 'git', url: 'git@github.com:acme/blog.git', branch: 'main' })
			})?.kind
		).toBe('git');
		const { agent, calls } = fakeAgent();
		const out = await runSiteDeploy(
			{
				...row,
				source: JSON.stringify({ kind: 'git', url: 'git@github.com:acme/blog.git', branch: 'main' })
			},
			{ kind: 'git', actor: 'admin' },
			{ agent, db, now }
		);
		expect(out).toMatchObject({
			status: 'ok',
			commit: 'deadbeef',
			releaseDir: '/srv/sites/blog/releases/20261214-160000'
		});
		const jobs = calls.filter((c) => c.op === 'job.runSteps').map((c) => c.params);
		expect(jobs.every((j) => j.user === 'caddy')).toBe(true);
		expect((jobs[0].steps as { name: string }[]).map((s) => s.name)).toEqual(['clone', 'commit']);
		expect(currentSiteRelease('blog', db)).toBe('/srv/sites/blog/releases/20261214-160000');
	});
	// regression: the panel ended after the switch; it went on with the release of before, and the
	// backup left out what the visitors saw
	it('takes a deploy that was cut after it went live for what it is', async () => {
		const db = testDb();
		createSite(siteInput.parse({ name: 'Blog', domains: 'blog.test', kind: 'static' }), db);
		const cut = (releaseDir: string) =>
			db
				.insert(deploy)
				.values({
					targetKind: 'site',
					targetId: 'blog',
					kind: 'git',
					actor: 'admin',
					status: 'running',
					startedAt: now().toISOString(),
					releaseDir
				})
				.run();
		cut('/srv/sites/blog/releases/1');
		interruptOnBoot(db);
		const { agent } = fakeAgent(undefined, [], { current: '/srv/sites/blog/releases/1/dist' });
		expect(await settleCutSiteDeploys({ db, agent })).toEqual(['blog']);
		expect(currentSiteRelease('blog', db)).toBe('/srv/sites/blog/releases/1');
		// one that was cut before the switch stays failed
		cut('/srv/sites/blog/releases/2');
		interruptOnBoot(db);
		expect(await settleCutSiteDeploys({ db, agent })).toEqual([]);
		expect(currentSiteRelease('blog', db)).toBe('/srv/sites/blog/releases/1');
	});

	it('publishes a folder of an account repository; an older release keeps its own', async () => {
		const db = testDb();
		const at = now().toISOString();
		db.insert(gitAccount)
			.values({
				id: 'ada',
				provider: 'gitlab',
				baseUrl: 'https://git.test:8443',
				login: 'ada',
				tokenEnc: encryptSecret('glpat-secret'),
				tokenKind: 'pat',
				status: 'ok',
				createdAt: at,
				updatedAt: at
			})
			.run();
		createSite(siteInput.parse({ name: 'Blog', domains: 'blog.test', kind: 'static' }), db);
		const source = {
			kind: 'git',
			url: 'https://git.test:8443/team/web/blog.git',
			branch: 'main',
			accountId: 'ada',
			repo: 'team/web/blog'
		} as const;
		setSiteSource('blog', { ...source, folder: 'docs/out' }, db);
		const first = fakeAgent();
		const release = '/srv/sites/blog/releases/20261214-160000';
		const out = await runSiteDeploy(
			getSite('blog', db)!,
			{ kind: 'git', actor: 'a' },
			{ agent: first.agent, db, now }
		);
		expect(out).toMatchObject({ status: 'ok', releaseDir: release });
		type Run = { user: string; cwd: string; steps: { name: string; args: string[] }[] };
		const runs = (calls: typeof first.calls) =>
			calls.filter((c) => c.op === 'job.runSteps').map((c) => c.params as unknown as Run);
		// the token stays with the Git user, in a folder no app can be named after
		const token = Buffer.from('oauth2:glpat-secret').toString('base64');
		const holders = runs(first.calls).filter((r) => JSON.stringify(r).includes(token));
		expect(holders.map((r) => r.cwd)).toEqual(['/srv/atc-git/site.blog']);
		expect(holders[0].user).not.toBe('caddy');
		const target = (calls: typeof first.calls) =>
			runs(calls)
				.flatMap((r) => r.steps)
				.find((s) => s.name === 'link')!.args[1];
		expect(target(first.calls)).toBe(`${release}/docs/out`);

		setSiteSource('blog', source, db);
		const back = fakeAgent();
		await runSiteDeploy(
			getSite('blog', db)!,
			{ kind: 'rollback', actor: 'a', releaseDir: release },
			{ agent: back.agent, db, now }
		);
		expect(target(back.calls)).toBe(`${release}/docs/out`);

		// a folder that is a link to somewhere else is not published
		setSiteSource('blog', { ...source, folder: 'etc' }, db);
		const linked = fakeAgent(undefined, [], { etc: '/etc' });
		const refused = await runSiteDeploy(
			getSite('blog', db)!,
			{ kind: 'git', actor: 'a' },
			{ agent: linked.agent, db, now: () => new Date('2026-12-14T17:00:00Z') }
		);
		expect(refused.status).toBe('failed');
		expect(refused.error).toContain('etc');
	});
	// regression: a link to a file of the server was published with the site
	it('does not publish a release with links that lead out of it', async () => {
		const db = testDb();
		const row = createSite(
			siteInput.parse({ name: 'Docs', domains: 'docs.test', kind: 'static' }),
			db
		);
		const { agent, calls } = fakeAgent(undefined, [{ path: 'img/x', target: '../../../shared' }]);
		const out = await runSiteDeploy(
			row,
			{ kind: 'archive', actor: 'admin', archivePath: '/srv/sites/docs/uploads/a.zip' },
			{ agent, db, now }
		);
		expect(out.status).toBe('failed');
		expect(out.error).toContain('img/x → ../../../shared');
		expect(
			calls.some((c) => c.params.lockKey && JSON.stringify(c.params).includes('current'))
		).toBe(false);
	});
	it('extracts archives and keeps the previous release current on failure', async () => {
		const db = testDb();
		const row = createSite(
			siteInput.parse({ name: 'Docs', domains: 'docs.test', kind: 'static' }),
			db
		);
		const ok = await runSiteDeploy(
			row,
			{ kind: 'archive', actor: 'admin', archivePath: '/srv/sites/docs/uploads/a.zip' },
			{ agent: fakeAgent().agent, db, now }
		);
		expect(ok.status).toBe('ok');
		const failed = await runSiteDeploy(
			row,
			{ kind: 'archive', actor: 'admin', archivePath: '/srv/sites/docs/uploads/b.zip' },
			{ agent: fakeAgent('swap').agent, db, now: () => new Date('2026-12-14T17:00:00Z') }
		);
		expect(failed.status).toBe('failed');
		expect(failed.error).toBe(m.deploy_error_step({ step: 'swap' }));
		expect(currentSiteRelease('docs', db)).toBe('/srv/sites/docs/releases/20261214-160000');
	});

	// regression: the switch was made and its answer lost with the connection: the deploy
	// counted as failed and removed the folder the site was being served from
	it('never removes the release the link shows, and counts the deploy as done', async () => {
		const db = testDb();
		const row = createSite(
			siteInput.parse({ name: 'Docs', domains: 'docs.test', kind: 'static' }),
			db
		);
		const fresh = '/srv/sites/docs/releases/20261214-170000';
		const { agent, calls } = fakeAgent('swap', [], { current: fresh });
		const out = await runSiteDeploy(
			row,
			{ kind: 'archive', actor: 'admin', archivePath: '/srv/sites/docs/uploads/b.zip' },
			{ agent, db, now: () => new Date('2026-12-14T17:00:00Z') }
		);
		const removed = (list: typeof calls) =>
			list
				.filter((c) => c.op === 'fs.delete')
				.flatMap((c) => c.params.paths as string[])
				.filter((p) => p.includes('/releases/'));
		expect(removed(calls)).toEqual([]);
		expect(out).toMatchObject({ status: 'ok', releaseDir: fresh });
		expect(currentSiteRelease('docs', db)).toBe(fresh);
		// a link that cannot be read: nothing is removed, and the deploy stays failed
		const blind = fakeAgent('swap');
		const call = blind.agent.call.bind(blind.agent);
		blind.agent.call = ((op: string, ...rest: unknown[]) =>
			op === 'fs.realpath'
				? Promise.reject(new Error('agent connection closed'))
				: (call as (...a: unknown[]) => Promise<unknown>)(op, ...rest)) as never;
		const second = await runSiteDeploy(
			row,
			{ kind: 'archive', actor: 'admin', archivePath: '/srv/sites/docs/uploads/c.zip' },
			{ agent: blind.agent, db, now: () => new Date('2026-12-14T18:00:00Z') }
		);
		expect(second.status).toBe('failed');
		expect(removed(blind.calls)).toEqual([]);
	});
});

describe('deploy history', () => {
	it('keeps an app and a site with the same id apart when filtered by target kind', async () => {
		const db = testDb();
		const row = createSite(
			siteInput.parse({ name: 'Shop', domains: 'shop.test', kind: 'static' }),
			db
		);
		const { agent } = fakeAgent();
		await runSiteDeploy(
			row,
			{ kind: 'rollback', actor: 'admin', releaseDir: '/srv/sites/shop/releases/1' },
			{ agent, db, now }
		);
		expect(listDeploys('shop', 5, db, 'site')).toHaveLength(1);
		expect(listDeploys('shop', 5, db, 'app')).toHaveLength(0);
		expect(listDeploys('shop', 5, db)).toHaveLength(1);
	});
});
