import { expect, it, vi } from 'vitest';
import { diskAnswers, onLiveDisk, USER_READS, within } from './disk-alive.ts';
import { Limiter } from './limiter.ts';
import { ops, type OpName } from '../../src/lib/shared/agent/ops.ts';

const alive = () => Promise.resolve({ blocks: 1, bavail: 1, bfree: 1, bsize: 1 });
const silent = () => Promise.resolve(null);
const missing = () => Promise.reject(Object.assign(new Error('no'), { code: 'ENOENT' }));
const never = <T>() => new Promise<T>(() => undefined);

// regression: a file call on a disk that does not answer never ends; each kept a thread of
// the agent and, for a listing, one of the four places of the heavy requests
it('does not begin to read a path whose disk does not answer', async () => {
	const run = vi.fn(() => Promise.resolve('listed'));
	await expect(
		onLiveDisk('fs.list', { path: '/mnt/dead/a' } as never, run, { ask: silent })
	).rejects.toMatchObject({ code: 'timeout', detail: { deadDisk: '/mnt/dead/a' } });
	expect(run).not.toHaveBeenCalled();
	// a disk that works, and a path that is not there on one: read as before
	expect(await onLiveDisk('fs.list', { path: '/srv' } as never, run, { ask: alive })).toBe(
		'listed'
	);
	await expect(diskAnswers('/srv/none', missing)).resolves.toBeUndefined();
	// what reads no path of the user's is not asked about anything
	const ask = vi.fn(silent);
	expect(await onLiveDisk('docker.containers', {} as never, run, { ask })).toBe('listed');
	expect(ask).not.toHaveBeenCalled();
});

it('gives up a short read that hangs, and its place among the heavy requests with it', async () => {
	// the disk died between the question and the read: four listings hang
	const heavy = new Limiter(4, 8);
	const hung = [1, 2, 3, 4].map(() =>
		heavy.run(
			() =>
				onLiveDisk('fs.list', { path: '/mnt/nfs' } as never, never, { ask: alive, deadlineMs: 30 }),
			new AbortController().signal
		)
	);
	for (const h of hung) await expect(h).rejects.toMatchObject({ code: 'timeout' });
	// the four places are free again: another heavy read is answered
	const docker = vi.fn(() => Promise.resolve('containers'));
	expect(await heavy.run(docker, new AbortController().signal)).toBe('containers');
	// a stat ends at the limit too; a count of a tree may take as long as it takes
	await expect(
		onLiveDisk('fs.stat', { path: '/mnt/nfs/a' }, never, { ask: alive, deadlineMs: 20 })
	).rejects.toMatchObject({ code: 'timeout' });
	let done: ((v: string) => void) | undefined;
	const slow = onLiveDisk('fs.du', { path: '/srv' }, () => new Promise<string>((r) => (done = r)), {
		ask: alive,
		deadlineMs: 5
	});
	await new Promise((r) => setTimeout(r, 25));
	done!('counted');
	expect(await slow).toBe('counted');
});

it('ends a wait at its limit and lets what comes in time through', async () => {
	await expect(within(10, never(), () => new Error('late'))).rejects.toThrow('late');
	expect(await within(1000, Promise.resolve(7), () => new Error('late'))).toBe(7);
	await expect(
		within(1000, Promise.reject(new Error('own')), () => new Error('late'))
	).rejects.toThrow('own');
});

it('knows every request that only reads a path of the file manager', () => {
	const reading = [
		'stat',
		'realpath',
		'list',
		'read',
		'hashes',
		'strayLinks',
		'download',
		'du',
		'search'
	];
	expect(Object.keys(USER_READS).sort()).toEqual(reading.map((r) => `fs.${r}`).sort());
	for (const op of Object.keys(USER_READS)) expect(ops[op as OpName]).toBeDefined();
});
