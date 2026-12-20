import { describe, expect, it } from 'vitest';
import { createDb, runMigrations } from './db/index.js';
import { listDeploys } from './apps.js';
import { createSite, siteInput } from './sites.js';
import { currentSiteRelease, runSiteDeploy, setSiteSource, siteSource } from './site-deploy.js';
import type { AgentLike } from './deploy.js';

function freshDb() {
	const db = createDb(':memory:');
	runMigrations(db);
	return db;
}

function fakeAgent(failStep?: string, links: { path: string; target: string }[] = []) {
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
		const db = freshDb();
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
	// regression (audit): a link to a file of the server was published with the site
	it('does not publish a release with links that lead out of it', async () => {
		const db = freshDb();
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
		const db = freshDb();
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
		expect(failed.error).toBe('step "swap" failed');
		expect(currentSiteRelease('docs', db)).toBe('/srv/sites/docs/releases/20261214-160000');
	});
});

describe('deploy history', () => {
	it('keeps an app and a site with the same id apart when filtered by target kind', async () => {
		const db = freshDb();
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
