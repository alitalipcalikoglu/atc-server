import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import * as fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { listDir } from './fs.ts';
import { getOp } from './registry.ts';

const lstats = vi.hoisted(() => ({ n: 0 }));
vi.mock('node:fs/promises', async (importActual) => {
	const real = await importActual<typeof fsp>();
	return {
		...real,
		lstat: (...a: Parameters<typeof real.lstat>) => {
			lstats.n++;
			return real.lstat(...a);
		}
	};
});

const list = (params: Record<string, unknown>) => {
	const op = getOp('fs.list')!;
	return op.handler(op.params.parse(params) as never, {
		id: 't',
		emit: () => {},
		signal: new AbortController().signal
	}) as Promise<{ total: number; entries: { name: string; type: string }[] }>;
};

// regression (user report): listing a big directory stat'ed every entry for a page of 200
describe('fs.list', () => {
	const dir = mkdtempSync(join(tmpdir(), 'atc-list-'));
	mkdirSync(join(dir, 'zdir'));
	for (let i = 0; i < 1000; i++)
		writeFileSync(join(dir, `f${String(i).padStart(4, '0')}`), 'x'.repeat(i));
	utimesSync(join(dir, 'f0007'), new Date(2030, 0, 1), new Date(2030, 0, 1));

	it('stats only the page when sorted by name, folders first', async () => {
		lstats.n = 0;
		const r = await list({ path: dir, offset: 0, limit: 50 });
		expect(r.total).toBe(1001);
		expect(r.entries.map((e) => e.name).slice(0, 3)).toEqual(['zdir', 'f0000', 'f0001']);
		expect(r.entries).toHaveLength(50);
		expect(lstats.n).toBeLessThanOrEqual(50);
		const next = await list({ path: dir, offset: 50, limit: 50 });
		expect(next.entries[0]?.name).toBe('f0049');
	});

	it('sorts by size or date across the whole directory', async () => {
		lstats.n = 0;
		const big = await list({ path: dir, sort: 'size', order: 'desc', limit: 2 });
		// the counter sees the agent's own reads: ordering by size needs them all
		expect(lstats.n).toBeGreaterThan(1000);
		expect(big.entries.map((e) => e.name)).toEqual(['zdir', 'f0999']);
		const newest = await list({ path: dir, sort: 'mtime', order: 'desc', limit: 2 });
		expect(newest.entries[1]?.name).toBe('f0007');
	});

	// regression (49al): every name of a huge directory was read into memory before one page
	it('pages a directory past the sort limit as a stream, in directory order, each entry once', async () => {
		writeFileSync(join(dir, '.hidden'), '');
		const params = (offset: number) =>
			getOp('fs.list')!.params.parse({ path: dir, hidden: false, offset, limit: 300 }) as never;
		const seen: string[] = [];
		for (let offset = 0; offset < 1200; offset += 300) {
			const r = await listDir(params(offset), 100);
			expect(r.sorted).toBe(false);
			expect(r.total).toBe(1001);
			seen.push(...r.entries.map((e) => e.name));
		}
		expect(seen).toHaveLength(1001);
		expect(new Set(seen).size).toBe(1001);
		expect(seen).not.toContain('.hidden');
		// within the limit the order is kept
		const small = await listDir(params(0), 5000);
		expect(small.sorted).toBe(true);
		expect(small.entries[0]?.name).toBe('zdir');
	});
});
