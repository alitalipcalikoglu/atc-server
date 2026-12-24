import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { noteHalf, sweepHalf } from './half-work.ts';
import { sweepRuntimeLeftovers } from './ops/runtime.ts';
import { transfer } from './ops/transfer.ts';

let dir: string;
const alive = () => Promise.resolve({ blocks: 1, bavail: 1, bfree: 1, bsize: 1 });
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'atc-half-'));
	process.env.ATC_HALF_NOTES = join(dir, 'notes');
});
afterEach(() => {
	delete process.env.ATC_HALF_NOTES;
	rmSync(dir, { recursive: true, force: true });
});
const notes = () => (existsSync(join(dir, 'notes')) ? readdirSync(join(dir, 'notes')) : []);

// audit 2026-12-23: a copy the agent ended in stayed where it was, half, and looked like a whole
// folder; nothing knew of it after the restart
it('removes at the start what an agent that ended was still writing, and only that', async () => {
	mkdirSync(join(dir, 'copy/sub'), { recursive: true });
	writeFileSync(join(dir, 'copy/sub/a'), 'half');
	writeFileSync(join(dir, 'other'), 'somebody else');
	// the agent ends here: nobody takes the note back
	await noteHalf(join(dir, 'copy'), 'copy');
	expect(notes()).toHaveLength(1);
	expect(await sweepHalf(alive)).toEqual([join(dir, 'copy')]);
	expect(readdirSync(dir).sort()).toEqual(['notes', 'other']);
	expect(notes()).toEqual([]);
});

it('leaves what took the name since, and what was finished', async () => {
	writeFileSync(join(dir, 'a'), 'half');
	await noteHalf(join(dir, 'a'), 'copy');
	// removed by its owner and made anew: another file under the same name
	rmSync(join(dir, 'a'));
	mkdirSync(join(dir, 'a'));
	writeFileSync(join(dir, 'a/theirs'), 'x');
	const done = await noteHalf(join(dir, 'a/theirs'), 'copy');
	await done();
	expect(await sweepHalf(alive)).toEqual([]);
	expect(existsSync(join(dir, 'a/theirs'))).toBe(true);
	expect(notes()).toEqual([]);
});

it('keeps the note of a disk that does not answer', async () => {
	writeFileSync(join(dir, 'a'), 'half');
	await noteHalf(join(dir, 'a'), 'copy');
	expect(await sweepHalf(() => Promise.resolve(null))).toEqual([]);
	expect(existsSync(join(dir, 'a'))).toBe(true);
	expect(notes()).toHaveLength(1);
});

it('is noted by a copy while it runs, and no longer once the copy is whole', async () => {
	mkdirSync(join(dir, 'from'));
	writeFileSync(join(dir, 'from/a'), 'content');
	let during: string[] = [];
	await transfer(join(dir, 'from'), join(dir, 'to'), false, {
		between: () => void (during = notes())
	});
	expect(during).toHaveLength(1);
	expect(notes()).toEqual([]);
	expect(await sweepHalf(alive)).toEqual([]);
	expect(existsSync(join(dir, 'to/a'))).toBe(true);
});

it('removes the archive and the folder of a Node installation that was cut off', async () => {
	const runtimes = join(dir, 'runtimes');
	mkdirSync(join(runtimes, 'node-v24.1.0-linux-x64/bin'), { recursive: true });
	mkdirSync(join(runtimes, 'node-v26.0.0-linux-x64.staging/bin'), { recursive: true });
	writeFileSync(join(runtimes, '.node-v26.0.0-linux-x64.tar.xz.part'), 'half');
	expect((await sweepRuntimeLeftovers(runtimes)).sort()).toEqual([
		'.node-v26.0.0-linux-x64.tar.xz.part',
		'node-v26.0.0-linux-x64.staging'
	]);
	expect(readdirSync(runtimes)).toEqual(['node-v24.1.0-linux-x64']);
});
