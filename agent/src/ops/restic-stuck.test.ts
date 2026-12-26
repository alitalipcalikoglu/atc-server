// quality review 2026-12-26: a restic that ran into the panel's own time limit was reported as
// cancelled by the user, and one that waited for a dead disk kept its place among the heavy work
// for ever, because its end was waited for without a limit
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';

const run = vi.hoisted(() => ({ body: '', child: null as ChildProcess | null }));
const root = mkdtempSync(join(tmpdir(), 'restic-stuck-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

vi.mock('node:child_process', async (actual) => {
	const real = await actual<typeof import('node:child_process')>();
	return {
		...real,
		spawn: (_cmd: string, args: string[], opts: object) => {
			if (args.includes('check') || args.includes('snapshots')) {
				run.child = real.spawn('sh', ['-c', run.body], { ...opts, env: process.env });
				return run.child;
			}
			return real.spawn('true', [], { ...opts, env: process.env });
		}
	};
});
vi.mock('node:fs/promises', async (actual) => {
	const real = await actual<typeof import('node:fs/promises')>();
	const at = (path: string) => (/^\/(run|var\/cache)\//.test(path) ? join(root, path) : path);
	return {
		...real,
		mkdir: (path: string, o?: object) => real.mkdir(at(path), o),
		writeFile: (path: string, data: string, o?: object) => real.writeFile(at(path), data, o),
		rm: (path: string, o?: object) => real.rm(at(path), o)
	};
});

await import('./restic.ts');
const { callOp } = await import('./op-call.ts');
const repo = { kind: 'local' as const, path: '/var/backups/none', password: 'not-a-real-one' };

/** Only the waits are held: the process and its pipes are real. */
beforeEach(() => {
	run.child = null;
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => vi.useRealTimers());
const started = async (): Promise<ChildProcess> => {
	const until = Date.now() + 10_000;
	while (!run.child?.stdout?.listenerCount('data')) {
		if (Date.now() > until) throw new Error('restic was not started');
		await new Promise((r) => setImmediate(r));
	}
	return run.child;
};
const said = (child: ChildProcess) =>
	new Promise<void>((done) => child.stderr!.once('data', () => done()));

it('ended by the time limit it says so, not that it was cancelled', async () => {
	run.body = 'trap "exit 130" TERM; echo ready >&2; while :; do sleep 0.05; done';
	const answer = expect(callOp('restic.snapshot', { repo, id: 'abcdef12' })).rejects;
	const over = answer.toMatchObject({ code: 'timeout' });
	await said(await started());
	await vi.advanceTimersByTimeAsync(600_000);
	await over;
});

it('one that takes no end is no longer waited for, and is killed', async () => {
	run.body = 'trap "" TERM; echo ready >&2; while :; do sleep 0.05; done';
	const stop = new AbortController();
	const over = expect(
		callOp('restic.check', { repo }, undefined, { signal: stop.signal })
	).rejects.toMatchObject({ code: 'cancelled' });
	const child = await started();
	await said(child);
	const gone = new Promise<string | null>((done) => child.once('exit', (_c, sig) => done(sig)));
	stop.abort();
	await vi.advanceTimersByTimeAsync(4 * 60_000);
	expect(child.signalCode).toBeNull();
	await vi.advanceTimersByTimeAsync(60_000);
	expect(await gone).toBe('SIGKILL');
	await over;
});
