import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import { BusyError } from './busy.js';
import { Cached } from './cache.js';
import {
	listBytes,
	ListTooBig,
	onSnapshotPressure,
	releaseList,
	SNAPSHOT_LIST_MAX_BYTES,
	SNAPSHOT_TOTAL_BYTES,
	snapshotBytes,
	SnapshotList,
	useList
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

// review: a list the cache dropped was called free while a page or a restore still worked with it,
// so the shared limit could be passed
it('a list counts until the last one who works with it is done', async () => {
	const MB = 1024 * 1024;
	const start = snapshotBytes();
	const load = vi.fn((mb: number) => {
		const list = new SnapshotList();
		list.bytes = mb * MB;
		list.book();
		return Promise.resolve(list.done());
	});
	const cache = new Cached('used', [], 60_000, load, 3, {
		bytesOf: () => 1,
		max: SNAPSHOT_LIST_MAX_BYTES,
		dropped: releaseList
	});
	onSnapshotPressure(() => cache.dropOldest());
	try {
		const [page, restore] = [await cache.get(60), await cache.get(60)].map((l) => useList(l));
		// the cache is emptied meanwhile (the card's button, the end of a backup)
		cache.invalidate();
		expect(snapshotBytes() - start).toBe(60 * MB);
		// read again beside it: 60 + 60; a third does not fit, dropping the kept one changes nothing
		const again = useList(await cache.get(60));
		const third = new SnapshotList();
		third.bytes = 20 * MB;
		expect(() => third.book()).toThrow(expect.objectContaining({ why: 'shared' }));
		expect(snapshotBytes() - start).toBe(120 * MB);
		page();
		page();
		expect(snapshotBytes() - start).toBe(120 * MB);
		restore();
		expect(snapshotBytes() - start).toBe(60 * MB);
		again();
		expect(snapshotBytes()).toBe(start);

		// invalidated while it is read: nobody keeps it, but those who waited work with it
		const waiting = cache.get(30);
		cache.invalidate();
		const done = useList(await waiting);
		expect(snapshotBytes() - start).toBe(30 * MB);
		done();
		expect(snapshotBytes()).toBe(start);
	} finally {
		onSnapshotPressure(() => false);
	}
});

it('never counts less than what is used, whatever comes at once', async () => {
	const start = snapshotBytes();
	const inUse = new Map<unknown, number>();
	const working = new Map<unknown, number>();
	const cache = new Cached(
		'storm',
		[],
		60_000,
		async (n: number) => {
			const list = new SnapshotList();
			for (let part = 0; part < 4; part++) {
				list.bytes += (2 + n) * 1024 * 1024;
				list.book();
				await new Promise((r) => setTimeout(r, n % 3));
			}
			return list.done();
		},
		3,
		{ bytesOf: () => 40 * 1024 * 1024, max: SNAPSHOT_LIST_MAX_BYTES, dropped: releaseList }
	);
	onSnapshotPressure(() => cache.dropOldest());
	let served = 0;
	try {
		await Promise.all(
			Array.from({ length: 120 }, async (_, i) => {
				await new Promise((r) => setTimeout(r, i % 40));
				if (i % 9 === 0) cache.invalidate();
				const n = i % 8;
				const rows = await cache.get(n).catch((e: unknown) => {
					// refused, never past the limit
					if (e instanceof ListTooBig || e instanceof BusyError) return null;
					throw e;
				});
				if (!rows) return;
				const done = useList(rows);
				inUse.set(rows, (2 + n) * 4 * 1024 * 1024);
				working.set(rows, (working.get(rows) ?? 0) + 1);
				await new Promise((r) => setTimeout(r, i % 5));
				const really = [...inUse.values()].reduce((a, b) => a + b, 0);
				expect(snapshotBytes() - start).toBeGreaterThanOrEqual(really);
				served++;
				const left = working.get(rows)! - 1;
				working.set(rows, left);
				if (left === 0) inUse.delete(rows);
				done();
			})
		);
	} finally {
		cache.invalidate();
		onSnapshotPressure(() => false);
	}
	expect(served).toBeGreaterThan(5);
	expect(snapshotBytes()).toBe(start);
});
