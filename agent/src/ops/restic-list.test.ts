import { describe, expect, it } from 'vitest';
import { MAX_FRAME_BYTES } from '../../../src/lib/shared/agent/protocol.ts';
import type { ResticSnapshot } from '../../../src/lib/shared/agent/ops.ts';
import { JsonArrayReader, PAGE_BYTES, PAGE_COUNT, Pager } from './restic-list.ts';

const snap = (i: number, extra: Partial<ResticSnapshot> = {}): ResticSnapshot => ({
	id: i.toString(16).padStart(64, '0'),
	shortId: i.toString(16).padStart(8, '0'),
	time: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(),
	hostname: 'h',
	paths: [`/srv/${i}`],
	tags: ['files'],
	summary: null,
	...extra
});
/** `text` cut into pieces of `size`, as a pipe may give it. */
const pieces = (text: string, size: number) =>
	Array.from({ length: Math.ceil(text.length / size) }, (_, i) =>
		text.slice(i * size, (i + 1) * size)
	);

// regression: the whole output of `restic snapshots` was held, parsed and mapped at once
describe('JsonArrayReader', () => {
	const list = [
		{ id: 'a', paths: ['/x/{"]'], tags: ['t\\"}'] },
		{ id: 'b', nested: { deep: [1, { a: '[' }] } },
		{ id: 'c' }
	];
	const text = `${JSON.stringify(list)}\n`;

	it('gives each element whole, whatever the pieces it came in', () => {
		for (const size of [1, 2, 3, 7, 64, text.length]) {
			const got: unknown[] = [];
			const r = new JsonArrayReader((e) => got.push(JSON.parse(e)));
			for (const p of pieces(text, size)) r.write(p);
			r.end();
			expect(got, `pieces of ${size}`).toEqual(list);
			expect(r.count).toBe(3);
		}
	});

	it('reads an empty list and none at all', () => {
		for (const t of ['[]\n', 'null\n', '']) {
			const got: string[] = [];
			const r = new JsonArrayReader((e) => got.push(e));
			r.write(t);
			r.end();
			expect(got, JSON.stringify(t)).toEqual([]);
		}
	});

	it('never takes a cut output for the whole list', () => {
		const r = new JsonArrayReader(() => undefined);
		r.write(text.slice(0, text.length - 5));
		expect(() => r.end()).toThrow(/cut/);
	});

	it('refuses what is not an array of objects', () => {
		for (const t of ['{"a":1}', '["a"]', '[1]', 'oops'])
			expect(() => new JsonArrayReader(() => undefined).write(t), t).toThrow();
	});

	it('holds no element longer than its bound, also across pieces', () => {
		const long = JSON.stringify([{ p: 'x'.repeat(1000) }]);
		for (const size of [10, long.length]) {
			const r = new JsonArrayReader(() => undefined, 500);
			expect(() => pieces(long, size).forEach((p) => r.write(p))).toThrow(/more than 500/);
		}
	});
});

// regression: pages of 500 by count only could pass the 1 MiB frame with long paths and tags
describe('Pager', () => {
	it('sends pages bounded by count', () => {
		const pages: number[] = [];
		const p = new Pager<ResticSnapshot>((rows) => pages.push(rows.length));
		for (let i = 0; i < PAGE_COUNT * 2 + 7; i++) p.add(snap(i));
		p.flush();
		expect(pages).toEqual([PAGE_COUNT, PAGE_COUNT, 7]);
	});

	it('sends pages bounded by bytes, each in one frame', () => {
		const frames: number[] = [];
		const seen: string[] = [];
		const p = new Pager<ResticSnapshot>((snapshots) => {
			seen.push(...snapshots.map((s) => s.id));
			frames.push(
				Buffer.byteLength(JSON.stringify({ id: 'x', event: 'progress', data: { snapshots } }))
			);
		});
		const long = (i: number) =>
			snap(i, { paths: Array.from({ length: 20 }, (_, j) => `/${'p'.repeat(1000)}/${j}`) });
		for (let i = 0; i < 300; i++) p.add(long(i));
		p.flush();
		expect(frames.length).toBeGreaterThan(1);
		for (const f of frames) expect(f).toBeLessThanOrEqual(PAGE_BYTES + 1024);
		expect(Math.max(...frames)).toBeLessThan(MAX_FRAME_BYTES / 2);
		expect(seen).toEqual(Array.from({ length: 300 }, (_, i) => snap(i).id));
	});
});
