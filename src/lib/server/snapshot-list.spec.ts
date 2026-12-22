import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { Cached } from './cache.js';
import {
	listBytes,
	ListTooBig,
	onSnapshotPressure,
	releaseList,
	SNAPSHOT_LIST_MAX_BYTES,
	SNAPSHOT_TOTAL_BYTES,
	snapshotBytes,
	SnapshotList
} from './snapshot-list.js';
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

// review: finished lists had a budget, those being read did not count
it('counts every list, read, kept or worked with, against one budget', async () => {
	const big = (mb: number, lean = false) => {
		const list = new SnapshotList(lean);
		list.bytes = mb * 1024 * 1024;
		return list;
	};
	const start = snapshotBytes();
	const cache = new Cached(
		'lists',
		[],
		60_000,
		(mb: number) => {
			const list = big(mb);
			list.book();
			return Promise.resolve(list.done());
		},
		3,
		{ bytesOf: () => 40 * 1024 * 1024, max: SNAPSHOT_LIST_MAX_BYTES, dropped: releaseList }
	);
	onSnapshotPressure(() => cache.dropOldest());
	try {
		await cache.get(40);
		const job = big(60, true);
		job.book();
		// over with this one: the kept list goes first
		const reading = big(50);
		reading.book();
		expect(cache.size).toBe(0);
		expect(snapshotBytes() - start).toBe(110 * 1024 * 1024);
		// nothing left to drop: refused, and it takes nothing
		const late = big(30);
		expect(() => late.book()).toThrow(expect.objectContaining({ why: 'shared' }));
		expect(snapshotBytes() - start).toBe(110 * 1024 * 1024);
		releaseList(job.done());
		reading.drop();
		expect(snapshotBytes()).toBe(start);
		// alone too big for a page; the lean one of a job may take all there is
		expect(() => big(65).book()).toThrow(ListTooBig);
		const lean = big(SNAPSHOT_TOTAL_BYTES / 1024 / 1024 - 1, true);
		lean.book();
		lean.drop();
		await cache.get(41);
		cache.invalidate();
		expect(snapshotBytes()).toBe(start);
	} finally {
		onSnapshotPressure(() => false);
	}
});

it('a job reads far more snapshots than a page: without the figures', () => {
	const paths = ['/srv/a', '/srv/b'];
	const before = live();
	const list = new SnapshotList(true);
	for (let i = 0; i < 50_000; i++) list.add(row(i, paths));
	const held = live() - before;
	expect(list.rows[5]).toMatchObject({ id: row(5, paths).id, summary: null });
	expect(list.bytes).toBeGreaterThan(held);
	// 300 000 of them stay inside the budget
	expect(list.bytes * 6).toBeLessThan(SNAPSHOT_TOTAL_BYTES);
	list.drop();
}, 60_000);
