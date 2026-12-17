import { beforeEach, describe, expect, it } from 'vitest';
import {
	cancelJob,
	getJob,
	JOB_MAX_LINES,
	JobConflictError,
	observeJob,
	resetJobs,
	jobHooks,
	runningJob,
	startJob,
	type JobEvent
} from './jobs.js';

const tick = () => new Promise((r) => setTimeout(r, 0));
import { JOB_STOPPED, jobFailed } from '#lib/jobs.js';

describe('jobs registry', () => {
	beforeEach(() => resetJobs());

	it('runs a job to completion and keeps the result', async () => {
		const job = startJob('t', (emit) => {
			emit('a');
			emit('b');
			return Promise.resolve({ n: 2 });
		});
		expect(job.status).toBe('running');
		await tick();
		expect(getJob(job.id)).toMatchObject({ status: 'ok', result: { n: 2 }, lines: ['a', 'b'] });
	});

	it('records a failure with its message', async () => {
		const job = startJob('t', () => Promise.reject(new Error('boom')));
		await tick();
		expect(getJob(job.id)).toMatchObject({ status: 'failed', error: 'boom' });
	});

	it('caps the retained lines and counts what was dropped', async () => {
		const job = startJob('t', (emit) => {
			for (let i = 0; i < JOB_MAX_LINES + 50; i++) emit(`l${i}`);
			return Promise.resolve();
		});
		await tick();
		const done = getJob(job.id)!;
		expect(done.lines).toHaveLength(JOB_MAX_LINES);
		expect(done.lines[0]).toBe('l50');
		expect(done.dropped).toBe(50);
	});

	it('allows only one running job of an exclusive kind', async () => {
		let release: () => void = () => {};
		const first = startJob('apt', () => new Promise<void>((r) => (release = r)), {
			exclusive: true
		});
		expect(runningJob('apt')?.id).toBe(first.id);
		expect(() => startJob('apt', () => Promise.resolve(), { exclusive: true })).toThrow(
			JobConflictError
		);
		// another kind is not blocked
		expect(() => startJob('other', () => Promise.resolve(), { exclusive: true })).not.toThrow();
		await tick();
		release();
		await tick();
		expect(() => startJob('apt', () => Promise.resolve(), { exclusive: true })).not.toThrow();
	});

	it('replays existing lines to a late observer, then follows and ends', async () => {
		let release: () => void = () => {};
		const job = startJob('t', async (emit) => {
			emit('one');
			await new Promise<void>((r) => (release = r));
			emit('two');
			return 'fin';
		});
		await tick();
		const seen: JobEvent[] = [];
		const stop = observeJob(job.id, (e) => seen.push(e))!;
		expect(seen).toEqual([{ type: 'line', line: 'one' }]);
		release();
		await tick();
		expect(seen.map((e) => e.type)).toEqual(['line', 'line', 'end']);
		stop();
	});

	it('replays a finished job in full and returns null for an unknown id', async () => {
		const job = startJob('t', (emit) => Promise.resolve(emit('x')));
		await tick();
		const seen: JobEvent[] = [];
		observeJob(job.id, (e) => seen.push(e));
		expect(seen.map((e) => e.type)).toEqual(['line', 'end']);
		expect(observeJob('nope', () => {})).toBeNull();
	});

	it('tells the finished hooks about every job, ok or failed', async () => {
		const seen: string[] = [];
		const hook = (j: { kind: string; status: string }) => seen.push(`${j.kind}:${j.status}`);
		jobHooks.finished.push(hook);
		try {
			startJob('a', () => Promise.resolve(1));
			startJob('b', () => Promise.reject(new Error('x')));
			await tick();
			await tick();
			expect(seen.sort()).toEqual(['a:ok', 'b:failed']);
		} finally {
			jobHooks.finished.splice(jobHooks.finished.indexOf(hook), 1);
		}
	});

	it('stops a job that allows it, and no other', async () => {
		const wait = (_: unknown, signal: AbortSignal) =>
			new Promise<void>((_ok, reject) =>
				signal.addEventListener('abort', () => reject(new Error('gone')))
			);
		const job = startJob('long', wait, { cancellable: true });
		const fixed = startJob('fixed', wait);
		await tick();
		expect(cancelJob(fixed.id)).toBe(false);
		expect(cancelJob('nope')).toBe(false);
		expect(cancelJob(job.id)).toBe(true);
		await tick();
		expect([job.status, job.error]).toEqual(['failed', JOB_STOPPED]);
		expect(cancelJob(job.id)).toBe(false);
		expect(jobFailed(job)).toBe(false);
	});
});
