import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { containerFigures, readContainers, type Known } from './docker-stats.ts';

const WEEK = 7 * 24 * 3600_000;
/** Containers whose processor time and clock the test sets. */
function engine(cpuMs: Record<string, number>) {
	const e = { at: 1_000_000, cpuMs, perSecond: 0 };
	const read = vi.fn((id: string) =>
		Promise.resolve(id in e.cpuMs ? { cpuMs: e.cpuMs[id]!, at: e.at, memoryBytes: 5 } : null)
	);
	const pass = (ms: number) => {
		e.at += ms;
		for (const id of Object.keys(e.cpuMs)) e.cpuMs[id]! += (e.perSecond * ms) / 1000;
	};
	const wait = vi.fn(() => Promise.resolve(pass(1000)));
	return { e, read, pass, wait };
}

describe('what a container uses now', () => {
	// regression: a container that had rested for a week and now ran at full load read 0.13 %
	it('is what it used since the last reading, not since it began', async () => {
		const { e, read, pass, wait } = engine({ a: WEEK * 0.001 });
		const last: Known = new Map();
		e.perSecond = 2000;
		expect((await containerFigures(['a'], read, last, wait))[0]!.cpuPct).toBe(200);
		expect(wait).toHaveBeenCalledOnce();
		e.perSecond = 500;
		pass(60_000);
		expect((await containerFigures(['a'], read, last, wait))[0]!.cpuPct).toBe(50);
		// the reading of a minute ago serves: nothing is waited for
		expect(wait).toHaveBeenCalledOnce();
		// the page is opened again after a day of rest: it asks what is used now
		e.perSecond = 0;
		pass(24 * 3600_000);
		e.perSecond = 1000;
		expect((await containerFigures(['a'], read, last, wait))[0]!.cpuPct).toBe(100);
	});

	it('begins anew for one that was started again, and forgets one that is gone', async () => {
		const { e, read, pass, wait } = engine({ a: 9000, b: 9000 });
		const last: Known = new Map();
		await containerFigures(['a', 'b'], read, last, wait);
		pass(60_000);
		e.cpuMs.a = 10;
		delete e.cpuMs.b;
		e.perSecond = 100;
		const now = await containerFigures(['a', 'b'], read, last, wait);
		expect(now).toEqual([{ id: 'a', cpuPct: 10, memoryBytes: 5 }]);
		expect([...last.keys()]).toEqual(['a']);
	});
});

describe('the control group of a container', () => {
	let root: string;
	beforeEach(() => void (root = mkdtempSync(join(tmpdir(), 'cg-'))));
	afterEach(() => rmSync(root, { recursive: true, force: true }));

	it('says the time it used and the memory it holds, as docker stats does', async () => {
		const id = 'a'.repeat(64);
		const dir = join(root, `system.slice/docker-${id}.scope`);
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, 'cpu.stat'), 'usage_usec 2500000\nuser_usec 1\n');
		writeFileSync(join(dir, 'memory.current'), '1000\n');
		writeFileSync(join(dir, 'memory.stat'), 'anon 700\ninactive_file 200\n');
		expect(await readContainers(root)(id)).toMatchObject({ cpuMs: 2500, memoryBytes: 800 });
	});
});
