import { afterEach, describe, expect, it, vi } from 'vitest';
import { afterRunningWork, runningWork } from './update-wait.js';
import { cancelJob, resetJobs, settled, startJob, type Job } from '#lib/server/platform/jobs.js';

const held = () => {
	let end = (): void => undefined;
	const job = startJob('backup.run', () => new Promise<void>((done) => (end = done)));
	return { job, end: () => end() };
};
const ended = async (job: Job) => {
	await settled(job.id, 2000);
	return job.status;
};

describe('an update beside running work', () => {
	afterEach(() => resetJobs());

	// regression: an update restarted the panel in the middle of a backup
	it('waits for what runs, and then starts', async () => {
		const work = held();
		const start = vi.fn(() => Promise.resolve({ id: 'u1' }));
		const job = afterRunningWork(start, { everyMs: 5 });
		expect(runningWork()).toEqual(['backup.run']);
		await new Promise((done) => setTimeout(done, 30));
		expect(start).not.toHaveBeenCalled();
		work.end();
		expect(await ended(job)).toBe('ok');
		expect(start).toHaveBeenCalledOnce();
	});

	it('never starts once it is stopped, nor after too long', async () => {
		const work = held();
		const start = vi.fn(() => Promise.resolve({ id: 'u1' }));
		const stopped = afterRunningWork(start, { everyMs: 5 });
		await new Promise((done) => setTimeout(done, 15));
		cancelJob(stopped.id);
		expect(await ended(stopped)).toBe('failed');
		const late = afterRunningWork(start, { everyMs: 5, maxMs: 10 });
		expect(await ended(late)).toBe('failed');
		work.end();
		expect(start).not.toHaveBeenCalled();
	});
});
