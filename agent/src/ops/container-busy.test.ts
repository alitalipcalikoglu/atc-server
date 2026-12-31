import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readWork, watchWork, worked, type Work } from './container-busy.ts';

describe('what a container has done', () => {
	let dir: string;
	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), 'busy-'));
	});
	afterEach(() => rm(dir, { recursive: true, force: true }));

	it('is read from its control group, all disks together', async () => {
		expect(await readWork(dir)).toBeNull();
		await writeFile(join(dir, 'cpu.stat'), 'usage_usec 1500\nuser_usec 1000\n');
		// regression: without the numbers of the disks one that only reads looked idle
		expect(await readWork(dir)).toBeNull();
		await writeFile(join(dir, 'io.stat'), '');
		expect(await readWork(dir)).toEqual({ cpuUs: 1500, ioBytes: 0 });
		await writeFile(
			join(dir, 'io.stat'),
			'8:0 rbytes=100 wbytes=20 rios=5 wios=1 dbytes=7 dios=0\n8:16 rbytes=3 wbytes=0 rios=1 wios=0\n'
		);
		expect(await readWork(dir)).toEqual({ cpuUs: 1500, ioBytes: 123 });
	});

	it('is work when it is more than looking after itself', () => {
		const at = (cpuMs: number, ioBytes = 0): Work => ({ cpuUs: cpuMs * 1000, ioBytes });
		expect(worked(at(0), at(600), 60_000)).toBe(false);
		expect(worked(at(0), at(3000), 60_000)).toBe(true);
		expect(worked(at(0), at(0, 60 * 40_000), 60_000)).toBe(true);
		expect(worked(at(500), at(1), 60_000)).toBe(true);
	});
});

// regression: a load that waited for a lock nobody gave back held its restore for good
describe('watching the load of a dump', () => {
	afterEach(() => vi.useRealTimers());
	const idle: Work = { cpuUs: 5, ioBytes: 0 };
	const looks = async (read: () => Work | null, fed: () => number, n = 4): Promise<number> => {
		vi.useFakeTimers();
		let seen = 0;
		const stop = watchWork(
			'db',
			fed,
			() => seen++,
			1000,
			() => Promise.resolve(read())
		);
		await vi.advanceTimersByTimeAsync(n * 1000 + 10);
		stop();
		await vi.advanceTimersByTimeAsync(5000);
		return seen;
	};

	it('sees nothing where neither the file nor the container goes on', async () => {
		// (the first look has nothing to compare with)
		expect(
			await looks(
				() => idle,
				() => 0
			)
		).toBe(1);
	});

	it('goes on while the file is read, and after it while the database works', async () => {
		let bytes = 0;
		expect(
			await looks(
				() => idle,
				() => (bytes += 10)
			)
		).toBe(4);
		let cpuUs = 0;
		expect(
			await looks(
				() => ({ cpuUs: (cpuUs += 900_000), ioBytes: 0 }),
				() => 10
			)
		).toBe(4);
	});

	it('ends nothing for want of knowing', async () => {
		expect(
			await looks(
				() => null,
				() => 0
			)
		).toBe(4);
	});
});
