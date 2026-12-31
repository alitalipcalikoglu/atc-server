import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	ceilingsFor,
	OWN_MEMORY_ROUNDS,
	PANEL_DROP_IN,
	reservedMb,
	watchOwnMemory,
	writePanelCeiling
} from './memory-ceilings.ts';

const MB = 1024 * 1024;
const GB = 1024 * MB;

// regression: the panel's upper ceiling (1 GB, fixed) was more than a 1 GB server has, and
// the agent had no ceiling at all
describe('the memory ceilings follow the memory of the server', () => {
	it('stay inside a server of 1 GB, with room for everything else', () => {
		// what the kernel reports on a "1 GB" machine
		const c = ceilingsFor(960 * MB);
		expect(c.panel).toEqual({ highMb: 384, maxMb: 512 });
		expect(c.agent).toEqual({ softMb: 288, hardMb: 416 });
		expect(c.panel.maxMb + c.agent.hardMb).toBeLessThan(960);
	});

	it('are what they were on a big server', () => {
		expect(ceilingsFor(8 * GB)).toEqual({
			panel: { highMb: 512, maxMb: 1024 },
			agent: { softMb: 384, hardMb: 768 }
		});
	});

	it('never fall below what the heap caps of the units need', () => {
		for (const total of [256 * MB, 512 * MB, 700 * MB]) {
			const c = ceilingsFor(total);
			expect(c.panel.highMb).toBeGreaterThanOrEqual(320);
			expect(c.panel.maxMb).toBeGreaterThanOrEqual(c.panel.highMb + 128);
			expect(c.agent.softMb).toBeGreaterThanOrEqual(256);
			expect(c.agent.hardMb).toBeGreaterThanOrEqual(c.agent.softMb + 128);
		}
	});

	it('rise with the memory in between', () => {
		const sizes = [1, 1.5, 2, 3, 4].map((gb) => ceilingsFor(gb * GB));
		for (let i = 1; i < sizes.length; i++) {
			expect(sizes[i]!.panel.maxMb).toBeGreaterThanOrEqual(sizes[i - 1]!.panel.maxMb);
			expect(sizes[i]!.agent.hardMb).toBeGreaterThanOrEqual(sizes[i - 1]!.agent.hardMb);
		}
	});
});

describe("the panel's ceiling as a drop-in of its unit", () => {
	let dir: string;
	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), 'ceil-'));
	});
	afterEach(() => rm(dir, { recursive: true, force: true }));

	it('is written once and read by systemd, and left alone while it says the same', async () => {
		const reload = vi.fn(() => Promise.resolve());
		expect(
			await writePanelCeiling({ totalBytes: 960 * MB, dir, unread: join(dir, 'unread'), reload })
		).toBe(true);
		const text = await readFile(join(dir, PANEL_DROP_IN), 'utf8');
		expect(text).toMatch(/^\[Service\]$/m);
		expect(text).toMatch(/^MemoryHigh=384M$/m);
		expect(text).toMatch(/^MemoryMax=512M$/m);
		expect(reload).toHaveBeenCalledTimes(1);
		expect(
			await writePanelCeiling({ totalBytes: 960 * MB, dir, unread: join(dir, 'unread'), reload })
		).toBe(false);
		expect(reload).toHaveBeenCalledTimes(1);
	});

	// measured 2026-12-26: with 28 MB left the panel, SSH and the watchdog waited minutes for their
	// own programs to be read from the disk again
	it('keeps memory for what must answer, a tenth of the server at most', async () => {
		await writePanelCeiling({
			totalBytes: 8 * GB,
			dir,
			unread: join(dir, 'unread'),
			reload: () => Promise.resolve()
		});
		const min = async (name: string) =>
			Number(/^MemoryMin=(\d+)M$/m.exec(await readFile(join(dir, name), 'utf8'))?.[1]);
		const units = ['atc-panel', 'atc-agent', 'caddy', 'docker', 'containerd', 'ssh'];
		const each = await Promise.all(units.map((u) => min(`${u}.service.d/atc-memory.conf`)));
		expect(each.every((mb) => mb >= 30)).toBe(true);
		// a group is protected no further than the slice it lies in
		expect(await min('system.slice.d/atc-memory.conf')).toBe(each.reduce((a, b) => a + b, 0));
		for (const total of [512 * MB, GB, 4 * GB, 64 * GB]) {
			const sum = Object.values(reservedMb(total)).reduce((a, b) => a + b, 0);
			expect(sum).toBeLessThanOrEqual((total / MB) * 0.13);
		}
	});

	it('follows a server whose memory was changed', async () => {
		const reload = vi.fn(() => Promise.resolve());
		await writePanelCeiling({ totalBytes: 960 * MB, dir, unread: join(dir, 'unread'), reload });
		expect(
			await writePanelCeiling({ totalBytes: 4 * GB, dir, unread: join(dir, 'unread'), reload })
		).toBe(true);
		expect(await readFile(join(dir, PANEL_DROP_IN), 'utf8')).toMatch(/^MemoryMax=1024M$/m);
		expect(reload).toHaveBeenCalledTimes(2);
	});
});

describe('the agent watches its own memory', () => {
	beforeEach(() => void vi.useFakeTimers());
	afterEach(() => void vi.useRealTimers());
	const ceilings = { softMb: 300, hardMb: 450 };
	const watch = (o: { rss: () => number; idle: () => boolean }) => {
		const restart = vi.fn();
		const stop = watchOwnMemory({ ...o, ceilings, restart, everyMs: 1000 });
		return { restart, stop };
	};

	it('does nothing below the ceiling, however long', () => {
		const { restart, stop } = watch({ rss: () => 200 * MB, idle: () => true });
		vi.advanceTimersByTime(60_000);
		expect(restart).not.toHaveBeenCalled();
		stop();
	});

	it('starts again over the soft ceiling, but only once nothing runs', () => {
		let idle = false;
		const { restart } = watch({ rss: () => 350 * MB, idle: () => idle });
		vi.advanceTimersByTime(30_000);
		expect(restart).not.toHaveBeenCalled();
		idle = true;
		vi.advanceTimersByTime(1000);
		expect(restart).toHaveBeenCalledExactlyOnceWith({ rssMb: 350, ceilingMb: 300, hard: false });
		// once: the restart is on its way
		vi.advanceTimersByTime(30_000);
		expect(restart).toHaveBeenCalledTimes(1);
	});

	it('does not wait for that over the hard ceiling', () => {
		const { restart } = watch({ rss: () => 500 * MB, idle: () => false });
		vi.advanceTimersByTime((OWN_MEMORY_ROUNDS - 1) * 1000);
		expect(restart).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1000);
		expect(restart).toHaveBeenCalledExactlyOnceWith({ rssMb: 500, ceilingMb: 450, hard: true });
	});

	it('takes one big answer on its way for what it is', () => {
		const samples = [200, 500, 500, 200, 500, 500, 200];
		let at = 0;
		const { restart, stop } = watch({
			rss: () => samples[Math.min(at++, samples.length - 1)]! * MB,
			idle: () => true
		});
		vi.advanceTimersByTime(20_000);
		expect(restart).not.toHaveBeenCalled();
		stop();
	});
});
