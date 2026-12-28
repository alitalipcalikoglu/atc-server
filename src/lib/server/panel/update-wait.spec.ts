import { afterEach, describe, expect, it, vi } from 'vitest';
import { claimDatabase } from '#lib/server/databases/holds.js';
import { closedToNewWork, handleChanges, openToNewWork } from '#lib/server/platform/new-work.js';
import { afterRunningWork, beginUpdate, endWatch, runningWork } from './update-wait.js';
import {
	cancelJob,
	resetJobs,
	settled,
	startAnyJob as startJob,
	type Job
} from '#lib/server/platform/jobs.js';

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
	afterEach(() => {
		resetJobs();
		openToNewWork();
	});

	// regression: an update restarted the panel in the middle of a backup
	it('waits for what runs, and then starts', async () => {
		const work = held();
		const start = vi.fn(() => Promise.resolve({ id: 'u1' }));
		const job = afterRunningWork(start, { everyMs: 5 });
		expect(runningWork()).toHaveLength(1);
		await new Promise((done) => setTimeout(done, 30));
		expect(start).not.toHaveBeenCalled();
		work.end();
		expect(await ended(job)).toBe('ok');
		expect(start).toHaveBeenCalledOnce();
	});

	// regression: between the look at the list and the restart anything could begin, and was cut
	it('takes no new work from its beginning to its end', async () => {
		const other = () => startJob('backup.run', () => Promise.resolve());
		Object.assign(endWatch, { ms: 1, slowMs: 1, silent: 3, unknown: 3 });
		let state = 'running';
		const status = vi.fn(() =>
			state === 'silent' ? Promise.reject(new Error('gone')) : Promise.resolve({ status: state })
		);
		const start = vi.fn(() => {
			expect(other).toThrow(/güncelleniyor/);
			return Promise.resolve({ id: 'u1' });
		});
		await beginUpdate(start, status as never);
		await vi.waitFor(() => expect(status.mock.calls.length).toBeGreaterThan(3));
		expect(other).toThrow(/güncelleniyor/);
		state = 'silent';
		// regression: after two minutes without an answer work began beside an update that still ran
		const asked = status.mock.calls.length;
		await vi.waitFor(() => expect(status.mock.calls.length).toBeGreaterThan(asked + 10));
		expect(other).toThrow(/güncelleniyor/);
		const upload = {
			request: new Request('http://x/', { method: 'PUT' }),
			route: { id: '/api' },
			locals: { user: { id: 1 } }
		};
		await expect(
			handleChanges({ event: upload as never, resolve: () => Promise.resolve(new Response()) })
		).rejects.toThrow(/güncelleniyor/);
		// a second one is refused by the agent, and does not open what the first one closed
		await expect(beginUpdate(() => Promise.reject(new Error('busy')))).rejects.toThrow('busy');
		expect(closedToNewWork()).toBe(true);
		state = 'rolled_back';
		await vi.waitFor(() => expect(closedToNewWork()).toBe(false));
		expect(other).not.toThrow();
	});

	it('goes on when the agent knows of no such update and none runs', async () => {
		Object.assign(endWatch, { ms: 1, slowMs: 1, silent: 3, unknown: 3 });
		const status = vi.fn(() => Promise.resolve({ status: 'unknown' }));
		await beginUpdate(() => Promise.resolve({ id: 'u1' }), status as never);
		await vi.waitFor(() => expect(closedToNewWork()).toBe(false));
		expect(status).toHaveBeenCalledTimes(3);
	});

	it('goes on at once when it could not start', async () => {
		await expect(beginUpdate(() => Promise.reject(new Error('no disk')))).rejects.toThrow(
			'no disk'
		);
		expect(closedToNewWork()).toBe(false);
	});

	it('waits for changes that are no job: a request that writes, a database that is held', async () => {
		expect(runningWork()).toEqual([]);
		const release = claimDatabase('shop', 'shared');
		expect(runningWork()).toHaveLength(1);
		release();
		let end = (): void => undefined;
		const request = (method: string, id: string, user: unknown = { id: 1 }) =>
			handleChanges({
				event: {
					request: new Request('http://x/', { method }),
					route: { id },
					locals: { user }
				} as never,
				resolve: () => new Promise((done) => (end = () => done(new Response())))
			});
		const put = Promise.resolve(request('PUT', '/api/files/upload'));
		expect(runningWork()).toHaveLength(1);
		end();
		await put;
		expect(runningWork()).toEqual([]);
		// regression: slow requests of anybody at the sign-in page held an update up without end
		const guest = Promise.resolve(request('POST', '/login', null));
		expect(runningWork()).toEqual([]);
		end();
		await guest;
		// the page that starts the update does not wait for itself
		const own = Promise.resolve(request('POST', '/(app)/settings'));
		expect(runningWork()).toEqual([]);
		end();
		await own;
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
