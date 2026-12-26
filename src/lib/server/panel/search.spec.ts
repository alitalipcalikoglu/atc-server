import { describe, expect, it } from 'vitest';
import { createDb, runMigrations } from '#lib/server/db/index.js';
import { stack } from '#lib/server/db/schema.js';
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

	// review: every row of every kind was read and filtered in memory, however many there were
	it('reads only the rows that may match, and still finds a name with Turkish letters', async () => {
		const big = createDb(':memory:');
		runMigrations(big);
		const row = (name: string) => ({
			name,
			dir: `/srv/stacks/${name}`,
			createdAt: '',
			updatedAt: ''
		});
		big
			.insert(stack)
			.values([...Array.from({ length: 600 }, (_, i) => row(`worker-${i}`)), row('İzleme')])
			.run();
		const none = () => Promise.resolve([]);
		// worker-59 and worker-590…599
		expect(await searchList(big, none, 50, 'worker-59')).toHaveLength(11);
		expect(await searchList(big, none, 50, 'nothing')).toEqual([]);
		expect((await searchFound('izleme', big, none)).map((i) => i.name)).toEqual(['İzleme']);
		// review: text with other letters than ASCII read the first 500 rows of the alphabet, and a
		// match after them was not found
		big
			.insert(stack)
			.values([...Array.from({ length: 600 }, (_, i) => row(`a-${i}`)), row('zz-Şükrü')])
			.run();
		expect((await searchFound('şükrü', big, none)).map((i) => i.name)).toEqual(['zz-Şükrü']);
		expect((await searchFound('SUKRU', big, none)).map((i) => i.name)).toEqual(['zz-Şükrü']);
		// no text: a bounded first page
		expect(await searchList(big, none, 50, '')).toHaveLength(500);
	});
});
