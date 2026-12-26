import { beforeEach, describe, expect, it } from 'vitest';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { createDb, runMigrations, type Db } from '#lib/server/db/index.js';
import { createSite, siteIdFor, siteInput } from '#lib/server/sites/sites.js';
import {
	clearLeftover,
	freeSiteName,
	noteLeftover,
	siteLeftovers,
	sweepSiteLeftovers
} from './site-leftovers.js';

let db: Db;
beforeEach(() => {
	db = createDb(':memory:');
	runMigrations(db);
});

/** An agent that deletes, or refuses every delete under `stuck`. */
const agentOf = (stuck?: string) => {
	const deleted: string[] = [];
	const call = ((op: string, params: { paths: string[] }) => {
		if (op === 'users.list')
			return Promise.resolve({ users: [{ name: 'site-blog', home: '/srv/site-builds/blog' }] });
		if (op === 'users.delete') deleted.push('account');
		if (op !== 'fs.delete') return Promise.resolve({});
		if (stuck && params.paths.some((p) => p.includes(stuck)))
			return Promise.reject(new AgentError('internal', 'EROFS: read-only file system'));
		deleted.push(...params.paths);
		return Promise.resolve({ ok: true });
	}) as never;
	return { deleted, a: { call } };
};

// audit 2026-12-23: a site delete that was stopped, or cut by a restart of the panel, left the
// folder on the disk with no record, and a new site of the same name published what was in it
describe('files of deleted sites', () => {
	it('removes at the next look what a cut delete left, and forgets it only then', async () => {
		noteLeftover('blog', db);
		noteLeftover('blog', db);
		expect(siteLeftovers(db)).toEqual(['blog']);
		const broken = agentOf('blog');
		expect(await sweepSiteLeftovers(broken.a, db)).toEqual({ removed: [], failed: ['blog'] });
		expect(siteLeftovers(db)).toEqual(['blog']);
		const { a, deleted } = agentOf();
		expect(await sweepSiteLeftovers(a, db)).toEqual({ removed: ['blog'], failed: [] });
		expect(deleted).toEqual(
			expect.arrayContaining(['account', '/srv/site-builds/blog', '/srv/sites/blog'])
		);
		expect(siteLeftovers(db)).toEqual([]);
	});

	it('clears the name before a new site takes it, or does not let the site be made', async () => {
		const id = siteIdFor('Blog', db);
		expect(id).toBe('blog');
		noteLeftover(id, db);
		await expect(freeSiteName(id, agentOf('blog').a, db)).rejects.toThrow('EROFS');
		expect(siteLeftovers(db)).toEqual(['blog']);
		const { a, deleted } = agentOf();
		await freeSiteName(id, a, db);
		expect(deleted.length).toBeGreaterThan(0);
		expect(siteLeftovers(db)).toEqual([]);
		// nothing written down: nothing is deleted under a name
		const clean = agentOf();
		await freeSiteName('shop', clean.a, db);
		expect(clean.deleted).toEqual([]);
	});

	it('leaves the folder of a site that has the name again', async () => {
		createSite(siteInput.parse({ name: 'Blog', domains: 'blog.test', kind: 'static' }), db);
		noteLeftover('blog', db);
		const { a, deleted } = agentOf();
		expect(await sweepSiteLeftovers(a, db)).toEqual({ removed: [], failed: [] });
		expect(deleted).toEqual([]);
		expect(siteLeftovers(db)).toEqual([]);
		clearLeftover('blog', db);
	});
});
