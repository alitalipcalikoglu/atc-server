import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { claimDatabase } from '#lib/server/databases/holds.js';
import {
	closedToChanges,
	closedToNewWork,
	closeToNewWork,
	handleChanges,
	openToNewWork
} from '#lib/server/platform/new-work.js';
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
			url: new URL('http://x/'),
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
		const request = (method: string, id: string, user: unknown = { id: 1 }, search = '') =>
			handleChanges({
				event: {
					request: new Request('http://x/', { method }),
					route: { id },
					url: new URL(`http://x/${search}`),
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
		const own = Promise.resolve(request('POST', '/(app)/settings', { id: 1 }, '?/updateStart'));
		expect(runningWork()).toEqual([]);
		end();
		await own;
		// regression: every other setting of that page passed too, and the restart cut it
		const other = Promise.resolve(request('POST', '/(app)/settings', { id: 1 }, '?/saveName'));
		expect(runningWork()).toHaveLength(1);
		end();
		await other;
	});

	// regression: only jobs and uploads were refused while an update ran; a form that writes by itself
	// was taken, and lost its second half to the restart
	it('takes no change while an update runs, and says why in the answer a form reads', async () => {
		closeToNewWork();
		const ask = (id: string, search = '', headers: Record<string, string> = {}, method = 'POST') =>
			Promise.resolve(
				handleChanges({
					event: {
						request: new Request('http://x/', { method, headers }),
						route: { id },
						url: new URL(`http://x/${search}`),
						locals: { user: { id: 1 } }
					} as never,
					resolve: () => Promise.resolve(new Response('through'))
				})
			);
		const form = { 'x-sveltekit-action': 'true' };
		for (const [id, search] of [
			['/(app)/sites/[id]', '?/save'],
			['/(app)/settings', '?/saveName'],
			['/(app)/settings', '?tab=general&/saveName'],
			// the source of the updates is a setting like any
			['/(app)/settings', '?/updateTokenClear'],
			['/(app)/settings', '?tab=updates&/updateFlag']
		] as const) {
			const answer = await ask(id, search, form);
			expect(answer.status).toBe(503);
			expect(answer.headers.get('retry-after')).toBe('5');
			expect(await answer.json()).toMatchObject({
				type: 'error',
				error: { message: expect.stringMatching(/güncelleniyor/) as unknown }
			});
		}
		await expect(ask('/api/git/device/[id]')).rejects.toThrow(/güncelleniyor/);
		for (const [id, search] of [
			['/(app)/settings', '?/updateClear'],
			['/(app)/settings', '?tab=updates&/updateCheck'],
			['/api/jobs/[id]/cancel', ''],
			['/(auth)/logout', ''],
			['/api/v1/[...path]', '']
		] as const)
			expect(await (await ask(id, search, form)).text()).toBe('through');
		expect(await (await ask('/(app)/sites/[id]', '', {}, 'GET')).text()).toBe('through');
	});

	// regression: the new panel answers while its installer still looks whether it is healthy, and took
	// changes the way back threw away; an update on the command line never closed the panel at all
	it('is closed to changes while an installer is at work, whoever started it', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'atc-mark-'));
		const mark = join(dir, 'changing.pid');
		try {
			expect(closedToChanges(mark)).toBe(false);
			// root's process 1 is there although it may not be ours to signal
			for (const pid of [process.pid, 1]) {
				writeFileSync(mark, String(pid));
				expect(closedToChanges(mark), String(pid)).toBe(true);
			}
			const gone = spawnSync('true').pid;
			for (const left of [String(gone), '', 'x', '0']) {
				writeFileSync(mark, left);
				expect(closedToChanges(mark), left).toBe(false);
			}
			writeFileSync(mark, String(process.pid));
			const longAgo = new Date(Date.now() - 7 * 3600_000);
			utimesSync(mark, longAgo, longAgo);
			expect(closedToChanges(mark)).toBe(false);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
		// an account made from an invitation would go with the database too; signing in stays open
		closeToNewWork();
		const guest = (id: string) =>
			Promise.resolve(
				handleChanges({
					event: {
						request: new Request('http://x/', { method: 'POST' }),
						route: { id },
						url: new URL('http://x/'),
						locals: { user: null }
					} as never,
					resolve: () => Promise.resolve(new Response('through'))
				})
			);
		await expect(guest('/(auth)/invite')).rejects.toThrow(/güncelleniyor/);
		expect(await (await guest('/(auth)/login')).text()).toBe('through');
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
