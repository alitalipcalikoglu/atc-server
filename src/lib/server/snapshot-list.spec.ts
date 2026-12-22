import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { Cached } from './cache.js';
import { listBytes, SNAPSHOT_LIST_MAX_BYTES, SnapshotList } from './snapshot-list.js';
import type { ResticSnapshot } from '#lib/shared/agent/ops.js';

setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc') as () => void;
const live = () => (gc(), process.memoryUsage().heapUsed);

/** As it comes off the wire: every text a new one. */
const row = (n: number, paths: string[]): ResticSnapshot =>
	JSON.parse(
		JSON.stringify({
			id: n.toString(16).padStart(64, '0'),
			shortId: n.toString(16).padStart(8, '0'),
			time: new Date(1_700_000_000_000 + n * 60_000).toISOString(),
			hostname: 'server.example.com',
			paths,
			tags: ['files', 'listed'],
			summary: { totalBytesProcessed: n * 1000, totalFilesProcessed: n, dataAdded: n }
		})
	) as ResticSnapshot;

// review: the panel holds whole lists inside a heap of 256 MB, and nothing said what one may take
it('holds tens of thousands of snapshots in a fraction of the heap, and knows what they take', () => {
	const paths = Array.from({ length: 30 }, (_, i) => `/opt/atc/apps/application-${i}/shared/data`);
	const before = live();
	const list = new SnapshotList();
	for (let i = 0; i < 50_000; i++) list.add(row(i, paths));
	const held = live() - before;
	expect(list.rows).toHaveLength(50_000);
	expect(list.rows[49_999]).toEqual(row(49_999, paths));
	expect(held).toBeLessThan(40 * 1024 * 1024);
	// counted, not guessed low
	expect(list.bytes).toBeGreaterThan(held);
	expect(listBytes(list.rows)).toBeGreaterThan(held);
	expect(list.bytes).toBeLessThan(SNAPSHOT_LIST_MAX_BYTES);
}, 60_000);

it('counts texts that differ from row to row', () => {
	const list = new SnapshotList();
	for (let i = 0; i < 100; i++) list.add(row(i, [`/${i}/${'x'.repeat(10_000)}`]));
	expect(list.bytes).toBeGreaterThan(100 * 10_000);
	expect(listBytes(list.rows)).toBeGreaterThan(100 * 10_000);
});

it('a cache with a budget drops the oldest values over it, never the newest', async () => {
	const c = new Cached('budget', [], 60_000, (n: number) => Promise.resolve(n), 10, {
		bytesOf: (n) => n,
		max: 100
	});
	await c.get(40);
	await c.get(50);
	expect(c.size).toBe(2);
	await c.get(30);
	expect(c.peek(40)).toBeNull();
	await c.get(500);
	expect(c.size).toBe(1);
	expect(c.peek(500)?.value).toBe(500);
});
