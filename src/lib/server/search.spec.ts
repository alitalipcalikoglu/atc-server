import { describe, expect, it } from 'vitest';
import { createDb, runMigrations } from './db/index.js';
import { stack } from './db/schema.js';
import { SEARCH_PER_KIND, searchFound, searchList } from './search.js';

const db = createDb(':memory:');
runMigrations(db);
db.insert(stack)
	.values({ name: 'blog', dir: '/srv/stacks/blog', createdAt: '', updatedAt: '' })
	.run();
const web = { id: 'c1', name: 'blog-web-1', image: 'nginx:1' };

describe('searchList', () => {
	it('lists the stacks and containers with the page each opens', async () => {
		const items = await searchList(db, () => Promise.resolve([web]));
		expect(items).toEqual([
			{ kind: 'stack', name: 'blog', detail: '', path: '/docker?tab=stacks' },
			{ kind: 'container', name: 'blog-web-1', detail: 'nginx:1', path: '/docker/c1' }
		]);
	});

	it('does not wait for a slow or broken Docker', async () => {
		const slow = () => new Promise<(typeof web)[]>(() => {});
		const started = Date.now();
		expect((await searchList(db, slow, 50)).map((i) => i.kind)).toEqual(['stack']);
		expect(Date.now() - started).toBeLessThan(1000);
		const broken = () => Promise.reject(new Error('cannot connect to Docker'));
		expect((await searchList(db, broken)).map((i) => i.kind)).toEqual(['stack']);
	});

	// review: the window got every site, app, database and container in one answer, thousands on a
	// big server, and looked through them in the browser
	it('sends what matches the text, a few of each kind', async () => {
		const many = Array.from({ length: 300 }, (_, i) => ({
			id: `c${i}`,
			name: `worker-${i}`,
			image: 'busybox'
		}));
		const all = () => Promise.resolve([...many, web]);
		const found = await searchFound('', db, all);
		expect(found.filter((i) => i.kind === 'container')).toHaveLength(SEARCH_PER_KIND);
		expect(found.filter((i) => i.kind === 'stack')).toHaveLength(1);
		expect((await searchFound('blog-web', db, all)).map((i) => i.name)).toEqual(['blog-web-1']);
		expect(await searchFound('nothing like it', db, all)).toEqual([]);
	});
});
