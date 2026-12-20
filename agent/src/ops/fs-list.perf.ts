// 49al: a directory of hundreds of thousands of files. The listing reads it as a stream; memory
// stays bounded, whichever page is asked. Run with `npm run test:perf` (FS_PERF_FILES to change N).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listDir } from './fs.ts';
import { getOp } from './registry.ts';

const N = Number(process.env.FS_PERF_FILES ?? 300_000);
let dir: string;

beforeAll(() => {
	dir = mkdtempSync(join(process.env.FS_PERF_DIR ?? tmpdir(), 'atc-perf-list-'));
	const t = performance.now();
	execFileSync('sh', [
		'-c',
		`cd "$1" && seq -w 1 ${N} | sed 's/^/file-/' | xargs touch`,
		'sh',
		dir
	]);
	console.log(`created ${N} files in ${Math.round(performance.now() - t)} ms`);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Time and the highest heap / RSS growth over the run, sampled every 2 ms. */
async function measure<T>(run: () => Promise<T>) {
	(globalThis as { gc?: () => void }).gc?.();
	const base = process.memoryUsage();
	let heap = 0;
	let rss = 0;
	const sample = () => {
		const now = process.memoryUsage();
		heap = Math.max(heap, now.heapUsed - base.heapUsed);
		rss = Math.max(rss, now.rss - base.rss);
	};
	const timer = setInterval(sample, 2);
	const t = performance.now();
	const value = await run();
	const ms = performance.now() - t;
	sample();
	clearInterval(timer);
	const mb = (b: number) => Math.round((b / 1024 / 1024) * 10) / 10;
	return { value, ms: Math.round(ms), heapMb: mb(heap), rssMb: mb(rss) };
}

const params = (offset: number) =>
	getOp('fs.list')!.params.parse({ path: dir, offset, limit: 200 }) as never;

describe(`fs.list over ${N} files`, () => {
	it('pages the directory with bounded memory', async () => {
		const first = await measure(() => listDir(params(0)));
		const deep = await measure(() => listDir(params(N - 200)));
		// what every listing cost before: all names in memory at once
		const whole = await measure(() => readdir(dir, { withFileTypes: true }));
		console.log(
			JSON.stringify(
				{
					files: N,
					firstPage: { ms: first.ms, heapMb: first.heapMb, rssMb: first.rssMb },
					lastPage: { ms: deep.ms, heapMb: deep.heapMb, rssMb: deep.rssMb },
					readdirAll: { ms: whole.ms, heapMb: whole.heapMb, rssMb: whole.rssMb }
				},
				null,
				1
			)
		);
		expect(first.value.total).toBe(N);
		expect(first.value.sorted).toBe(false);
		expect(first.value.entries).toHaveLength(200);
		expect(deep.value.entries).toHaveLength(200);
		// one page and the sort window at most, not all names
		expect(first.heapMb).toBeLessThan(whole.heapMb);
	});
});
