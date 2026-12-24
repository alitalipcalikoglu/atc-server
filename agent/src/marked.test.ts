import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { endMarked, EXEC_MARK, markedPids } from './marked.ts';

const alive = (pid: number): boolean => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};
const start = (script: string, id: string) =>
	spawn('sh', ['-c', script], {
		env: { PATH: '/usr/bin:/bin', [EXEC_MARK]: id },
		stdio: 'ignore',
		detached: true
	});
const gone = (child: ReturnType<typeof spawn>) =>
	new Promise<void>((done) => child.once('exit', () => done()));

// audit 2026-12-23: a command inside a container went on after the docker client that had started
// it was ended; nothing but its own environment tells which process it is
describe('processes that carry a mark', () => {
	it('are found by it and by nothing else', async () => {
		const id = randomUUID();
		const child = start('exec sleep 30', id);
		const other = start('exec sleep 30', randomUUID());
		await expect.poll(() => markedPids(EXEC_MARK, id)).toEqual([child.pid]);
		// a longer value that begins the same is another mark
		expect(await markedPids(EXEC_MARK, id.slice(0, 8))).toEqual([]);
		expect(await markedPids(EXEC_MARK, id, '/nonexistent')).toEqual([]);
		child.kill('SIGKILL');
		other.kill('SIGKILL');
	});

	it('are ended, also one that does not listen and those it started', async () => {
		const id = randomUUID();
		// the shell ignores SIGTERM; its child inherits the mark
		const deaf = start('trap "" TERM; sleep 30 & while :; do sleep 0.2; done', id);
		const ended = gone(deaf);
		await expect
			.poll(async () => (await markedPids(EXEC_MARK, id)).length)
			.toBeGreaterThanOrEqual(2);
		const all = await markedPids(EXEC_MARK, id);
		expect(await endMarked(EXEC_MARK, id, { graceMs: 300 })).toBe(all.length);
		await ended;
		await expect.poll(() => all.filter(alive)).toEqual([]);
		await expect.poll(() => markedPids(EXEC_MARK, id)).toEqual([]);
		expect(await endMarked(EXEC_MARK, id)).toBe(0);
	});

	it('leave out the ones the caller ends another way', async () => {
		const id = randomUUID();
		const child = start('exec sleep 30', id);
		await expect.poll(() => markedPids(EXEC_MARK, id)).toEqual([child.pid]);
		expect(await endMarked(EXEC_MARK, id, { skip: [child.pid!], graceMs: 100 })).toBe(0);
		expect(alive(child.pid!)).toBe(true);
		child.kill('SIGKILL');
	});
});
