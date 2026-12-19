import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { createDb, runMigrations } from './db/index.js';

const state = vi.hoisted(() => ({ db: null as ReturnType<typeof createDb> | null }));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('./db/index.js')>()),
	getDb: () => state.db
}));

import { JOB_INTERRUPTED } from '#lib/jobs.js';
import { deploy, jobQueue } from './db/schema.js';
import { enqueue, isQueued, registerQueueHandler, resumeQueueOnBoot } from './job-queue.js';
import { dbJobStore, interruptOnBoot } from './job-store.js';
import { getJob, listJobs, resetJobs, setJobStore, startJob } from './jobs.js';
import { z } from 'zod';

const ended = (id: string) =>
	vi.waitFor(() => expect(getJob(id)?.status).not.toBe('running'), { timeout: 2000 });

/** A panel restart: the memory is gone, the database stays. */
function restart(): void {
	resetJobs();
	setJobStore(null);
	interruptOnBoot(state.db!);
	setJobStore(dbJobStore(state.db!));
}

beforeEach(() => {
	state.db = createDb(':memory:');
	runMigrations(state.db);
	resetJobs();
	setJobStore(dbJobStore(state.db));
});
afterEach(() => setJobStore(null));

// user request: background work must survive a panel restart
describe('jobs kept across a restart', () => {
	it('keeps a finished job with its log and result', async () => {
		const job = startJob('files.copy', (emit) => {
			emit('copying a');
			emit('copying b');
			return Promise.resolve({ files: 2 });
		});
		await ended(job.id);
		restart();
		expect(getJob(job.id)).toMatchObject({
			status: 'ok',
			lines: ['copying a', 'copying b'],
			result: { files: 2 }
		});
		expect(listJobs().map((j) => j.id)).toContain(job.id);
	});

	it('ends a job and its deploy record as interrupted when the panel stopped while it ran', () => {
		startJob('deploy:app:shop', () => new Promise(() => {}));
		state
			.db!.insert(deploy)
			.values({
				targetKind: 'app',
				targetId: 'shop',
				kind: 'git',
				status: 'running',
				actor: 'admin',
				startedAt: new Date().toISOString()
			})
			.run();
		restart();
		const [job] = listJobs();
		expect(job).toMatchObject({ status: 'failed', error: JOB_INTERRUPTED });
		const row = state.db!.select().from(deploy).where(eq(deploy.targetId, 'shop')).get();
		expect(row).toMatchObject({ status: 'failed' });
		expect(row?.log).toContain('the panel restarted');
	});

	it('keeps the newest lines of a long job', async () => {
		const job = startJob('apt.upgrade', (emit) => {
			for (let i = 0; i < 2100; i++) emit(`line ${i}`);
			return Promise.resolve();
		});
		await ended(job.id);
		restart();
		const lines = getJob(job.id)!.lines;
		expect(lines).toHaveLength(2000);
		expect(lines.at(-1)).toBe('line 2099');
	});
});

describe('queued work', () => {
	it('is kept once per key and starts after a restart', () => {
		const started: string[] = [];
		registerQueueHandler('test', z.object({ id: z.string() }), ({ id }) => started.push(id));
		expect(enqueue('deploy:site:blog', 'test', { id: 'blog' })).toBe(true);
		// a second push to the same target is the same work
		expect(enqueue('deploy:site:blog', 'test', { id: 'blog' })).toBe(false);
		expect(state.db!.select().from(jobQueue).all()).toHaveLength(1);
		restart();
		expect(resumeQueueOnBoot()).toBe(1);
		expect(started).toEqual(['blog']);
		expect(isQueued('deploy:site:blog')).toBe(false);
	});

	it('drops an entry whose parameters do not fit its handler', () => {
		const started: unknown[] = [];
		registerQueueHandler('strict', z.object({ id: z.string() }).strict(), (p) => started.push(p));
		enqueue('k', 'strict', { id: 1 });
		expect(resumeQueueOnBoot()).toBe(0);
		expect(started).toEqual([]);
		expect(isQueued('k')).toBe(false);
	});
});
