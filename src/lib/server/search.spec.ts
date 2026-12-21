import { describe, expect, it } from 'vitest';
import { createDb, runMigrations } from './db/index.js';
import { stack } from './db/schema.js';
import { searchList } from './search.js';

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
});
