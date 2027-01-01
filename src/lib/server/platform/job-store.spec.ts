import { BusyError } from './busy.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { createDb } from '#lib/server/db/index.js';

const state = vi.hoisted(() => ({ db: null as ReturnType<typeof createDb> | null }));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/db/index.js')>()),
	getDb: () => state.db
}));

import { JOB_INTERRUPTED } from '#lib/jobs.js';
import { deploy, job as jobTable, jobQueue, notificationEvent } from '#lib/server/db/schema.js';
import {
	enqueue,
	finishQueued,
	postponeQueued,
	queuedState,
	QUEUE_MAX_ATTEMPTS,
	queueBackoffMs,
	registerQueueHandler,
	resumeQueueOnBoot,
	retryQueued,
	startQueued
} from './job-queue.js';
import { dbJobStore, interruptOnBoot, KEEP_JOBS } from './job-store.js';
import { getJob, listJobs, resetJobs, setJobStore, startAnyJob as startJob } from './jobs.js';
import { z } from 'zod';
import { testDb } from '#lib/server/db/db-testing.js';

/** Whether the key waits in the line. */
const isQueued = (key: string): boolean =>
	state.db!.select().from(jobQueue).where(eq(jobQueue.key, key)).get() !== undefined;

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
	state.db = testDb();
	resetJobs();
	setJobStore(dbJobStore(state.db));
});
afterEach(() => setJobStore(null));

// user request: background work must survive a panel restart
describe('jobs kept across a restart', () => {
	// regression: by its start, a job of many hours fell off the list the moment it ended
	it('lists what runs, then what ended last', () => {
		const store = dbJobStore(state.db!);
		const add = (id: string, startedAt: string, finishedAt: string | null) =>
			state
				.db!.insert(jobTable)
				.values({ id, kind: 't', status: finishedAt ? 'ok' : 'running', startedAt, finishedAt })
				.run();
		add('long', '2026-12-01T00:00:00Z', '2026-12-02T00:00:00Z');
		add('short', '2026-12-01T10:00:00Z', '2026-12-01T10:01:00Z');
		add('old-running', '2026-11-30T00:00:00Z', null);
		expect(store.list(2).map((j) => j.id)).toEqual(['old-running', 'long']);
	});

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

	// regression: a backup of many hours was older than 200 short jobs, and its record went with its
	// log while it still ran
	it('never lets go of a job that still runs, however many ended after it', () => {
		const store = dbJobStore(state.db!);
		const at = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString();
		const one = (id: string, n: number) => {
			const made = {
				id,
				kind: 'k',
				startedAt: at(n),
				finishedAt: null,
				status: 'running' as const
			};
			return {
				...made,
				lines: [],
				dropped: 0,
				result: null,
				error: null,
				notReady: [],
				warnings: [],
				cancellable: false
			};
		};
		store.insert(one('long', 0));
		store.append('long', 0, ['first line'], 100);
		for (let n = 1; n <= KEEP_JOBS + 5; n++) {
			const j = one(`j${n}`, n);
			store.insert(j);
			store.finish({ ...j, status: 'ok', finishedAt: at(n) });
		}
		expect(store.get('long')).toMatchObject({ status: 'running', lines: ['first line'] });
		expect(store.get('j5')).toBeUndefined();
		expect(store.get('j6')).toBeDefined();
		// and not the moment it ends either, though it began before all of them
		const left = { notReady: ['db'], warnings: ['the alias info@'] };
		store.finish({ ...one('long', 0), status: 'ok', finishedAt: at(1000), ...left });
		expect(store.get('long')).toMatchObject({
			status: 'ok',
			...left,
			lines: ['first line']
		});
		expect(store.get('j6')).toBeUndefined();
		expect(() => store.finish({ ...one('none', 1), status: 'ok', finishedAt: at(1) })).toThrow(
			'no record'
		);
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
		registerQueueHandler('test', z.object({ id: z.string() }), ({ id }) => void started.push(id));
		expect(enqueue('deploy:site:blog', 'test', { id: 'blog' })).toBe(true);
		// a second push to the same target is the same work
		expect(enqueue('deploy:site:blog', 'test', { id: 'blog' })).toBe(false);
		expect(state.db!.select().from(jobQueue).all()).toHaveLength(1);
		restart();
		expect(resumeQueueOnBoot()).toBe(1);
		expect(started).toEqual(['blog']);
		// kept while the job it started runs, gone once it ended
		expect(isQueued('deploy:site:blog')).toBe(true);
		finishQueued('deploy:site:blog');
		expect(isQueued('deploy:site:blog')).toBe(false);
	});

	// regression: the entry went as soon as its job started; a stop of the panel during that job
	// lost the work (the job ended "interrupted" and nothing started it again)
	it('starts work again at boot whose job the stop of the panel cut short', () => {
		const started: string[] = [];
		registerQueueHandler('cut', z.object({ id: z.string() }), ({ id }) => void started.push(id));
		enqueue('deploy:app:shop', 'cut', { id: 'shop' });
		expect(startQueued('deploy:app:shop')).toBe(true);
		expect(state.db!.select().from(jobQueue).get()).toMatchObject({ status: 'running' });
		restart();
		expect(resumeQueueOnBoot()).toBe(1);
		expect(started).toEqual(['shop', 'shop']);
	});

	// regression: a push while its target deployed was merged into the running deploy, which had
	// read the commit before the push came
	it('runs work once more that was asked for while it ran, and only once', () => {
		const started: string[] = [];
		registerQueueHandler(
			'again',
			z.object({ n: z.number() }),
			({ n }) => void started.push(String(n))
		);
		enqueue('deploy:app:shop', 'again', { n: 1 });
		startQueued('deploy:app:shop');
		expect(enqueue('deploy:app:shop', 'again', { n: 2 })).toBe(true);
		expect(enqueue('deploy:app:shop', 'again', { n: 3 })).toBe(false);
		expect(state.db!.select().from(jobQueue).get()).toMatchObject({ status: 'again' });
		expect(finishQueued('deploy:app:shop')).toBe(true);
		// with what was asked for last
		expect(started).toEqual(['1', '3']);
		expect(finishQueued('deploy:app:shop')).toBe(false);
		expect(isQueued('deploy:app:shop')).toBe(false);
	});

	// regression: a second request for work that still waited was dropped with what it asked for, and
	// the minute task could start an entry it had just found running
	it('runs what waits with what was asked for last, and never twice at once', () => {
		const started: string[] = [];
		const take = ({ n }: { n: number }) => void started.push(String(n));
		registerQueueHandler('newest', z.object({ n: z.number() }), take);
		enqueue('deploy:app:shop', 'newest', { n: 1 });
		expect(enqueue('deploy:app:shop', 'newest', { n: 2 })).toBe(false);
		expect(startQueued('deploy:app:shop')).toBe(true);
		expect(startQueued('deploy:app:shop')).toBe(false);
		enqueue('deploy:app:shop', 'newest', { n: 3 });
		expect(startQueued('deploy:app:shop')).toBe(false);
		expect(started).toEqual(['2']);
	});

	// regression: a write the database refused right after the start left the entry at `starting`,
	// where neither the end of its job nor the same work asked for again found it until a restart
	it('finds an entry again whose start or end could not be written down', () => {
		const started: string[] = [];
		registerQueueHandler('refused', z.object({ id: z.string() }), ({ id }) => {
			started.push(id);
		});
		const refuse = (when: string) =>
			state.db!.$client.exec(
				`create trigger refuse before ${when} begin select raise(abort, 'disk I/O error'); end`
			);
		const allow = () => state.db!.$client.exec('drop trigger refuse');
		const key = 'deploy:app:shop';
		const row = () => state.db!.select().from(jobQueue).get();
		enqueue(key, 'refused', { id: 'shop' });
		refuse("update on job_queue when new.status = 'running'");
		expect(startQueued(key)).toBe(true);
		expect(row()).toMatchObject({ status: 'starting' });
		allow();
		// asked for meanwhile: it runs once more after this one
		expect(enqueue(key, 'refused', { id: 'shop' })).toBe(true);
		refuse('delete on job_queue');
		expect(finishQueued(key)).toBe(true);
		expect(started).toEqual(['shop', 'shop']);
		// the end is refused: the minute task writes it down, and does not start it a third time
		expect(finishQueued(key)).toBe(false);
		expect(row()).toMatchObject({ status: 'running' });
		allow();
		expect(retryQueued()).toBe(0);
		expect(row()).toBeUndefined();
		expect(started).toHaveLength(2);
		// one left at `starting` with nobody at work on it is started
		enqueue(key, 'refused', { id: 'shop' });
		state.db!.update(jobQueue).set({ status: 'starting' }).run();
		expect(retryQueued()).toBe(1);
		expect(row()).toMatchObject({ status: 'running' });
	});

	// regression: the entry left the table before its handler ran, so a start that
	// failed (or a crash in between) lost the queued work
	it('keeps an entry whose start failed and tries it again later, up to a limit', () => {
		let fails = 2;
		const started: string[] = [];
		registerQueueHandler('flaky', z.object({ id: z.string() }), ({ id }) => {
			if (fails-- > 0) throw new Error('agent not ready');
			started.push(id);
		});
		const t0 = new Date('2026-12-19T10:00:00Z');
		enqueue('deploy:app:shop', 'flaky', { id: 'shop' });
		expect(startQueued('deploy:app:shop', undefined, t0)).toBe(false);
		const row = state.db!.select().from(jobQueue).get()!;
		expect(row).toMatchObject({ status: 'waiting', attempts: 1, lastError: 'agent not ready' });
		// not before its wait is over
		expect(retryQueued(undefined, t0)).toBe(0);
		expect(retryQueued(undefined, new Date(t0.getTime() + queueBackoffMs(1)))).toBe(0);
		expect(state.db!.select().from(jobQueue).get()).toMatchObject({ attempts: 2 });
		expect(retryQueued(undefined, new Date(t0.getTime() + 60 * 60_000))).toBe(1);
		expect(started).toEqual(['shop']);
		expect(state.db!.select().from(jobQueue).get()).toMatchObject({
			status: 'running',
			attempts: 2
		});

		registerQueueHandler('broken', z.object({}), () => {
			throw new Error('always');
		});
		enqueue('k2', 'broken', {});
		for (let i = 0; i < QUEUE_MAX_ATTEMPTS; i++) startQueued('k2');
		expect(isQueued('k2')).toBe(false);
	});

	// regression: a full line counted as a failed start, and a push was dropped without a word
	it('waits as long as the line is full, and says so when it gives up on work that fails', () => {
		let full = true;
		const gaveUp: string[] = [];
		registerQueueHandler(
			'push',
			z.object({ id: z.string() }),
			() => {
				throw full ? new BusyError('the line is full') : new Error('no such app');
			},
			({ id }, error) => gaveUp.push(`${id}: ${error}`)
		);
		enqueue('k3', 'push', { id: 'shop' });
		for (let i = 0; i < QUEUE_MAX_ATTEMPTS + 3; i++) startQueued('k3');
		expect(isQueued('k3')).toBe(true);
		expect(gaveUp).toEqual([]);
		full = false;
		for (let i = 0; i < QUEUE_MAX_ATTEMPTS; i++) startQueued('k3');
		expect(isQueued('k3')).toBe(false);
		expect(gaveUp).toEqual(['shop: no such app']);
		// regression: work without words of its own for that ended in the journal alone
		registerQueueHandler('quiet', z.object({}), () => {
			throw new Error('no image');
		});
		enqueue('stack:shop', 'quiet', {});
		for (let i = 0; i < QUEUE_MAX_ATTEMPTS; i++) startQueued('stack:shop');
		expect(isQueued('stack:shop')).toBe(false);
		expect(state.db!.select().from(notificationEvent).all()).toMatchObject([
			{ kind: 'schedule.failed', body: 'no image' }
		]);
	});

	// regression: the entry was gone before the word of it was stored: a failure between lost both
	it('stays when nobody could be told that it was given up', () => {
		registerQueueHandler(
			'untold',
			z.object({}),
			() => {
				throw new Error('no image');
			},
			() => {
				throw new Error('disk full');
			}
		);
		enqueue('k9', 'untold', {});
		for (let i = 0; i < QUEUE_MAX_ATTEMPTS; i++) startQueued('k9');
		expect(isQueued('k9')).toBe(true);
	});

	// regression: work of a kind this version does not know, or cannot read, went with a log line only
	it('tells when queued work cannot be read', () => {
		registerQueueHandler('strict', z.object({ id: z.string() }), () => 'started');
		enqueue('deploy:site:a', 'strict', { other: 1 });
		enqueue('deploy:site:b', 'unknown', {});
		for (const key of ['deploy:site:a', 'deploy:site:b']) {
			expect(startQueued(key)).toBe(false);
			expect(isQueued(key)).toBe(false);
		}
		const told = state.db!.select().from(notificationEvent).all();
		expect(told.map((e) => e.kind)).toEqual(['schedule.failed', 'schedule.failed']);
		expect(told[1]?.title).toContain('deploy:site:b');
	});

	// regression: a wait written while the clock was ahead held the work until that date
	it('does not wait for a date further off than any wait', () => {
		const t0 = new Date('2026-12-19T10:00:00Z');
		registerQueueHandler('clock', z.object({}), () => 'started');
		enqueue('k4', 'clock', {});
		state.db!.update(jobQueue).set({ nextAt: '2027-03-01T00:00:00.000Z' }).run();
		expect(retryQueued(undefined, t0)).toBe(1);
	});

	// regression: work that has to be done in the end was forgotten with its first failed job
	it('puts off work whose job failed, and never forgets it', () => {
		let runs = 0;
		registerQueueHandler('must', z.object({}), () => void runs++);
		enqueue('k3', 'must', {});
		let at = new Date('2026-12-19T10:00:00Z');
		expect(startQueued('k3', undefined, at)).toBe(true);
		for (let i = 1; i < QUEUE_MAX_ATTEMPTS; i++) {
			postponeQueued('k3', 'the agent is away', undefined, at);
			expect(queuedState('k3')).toEqual({ status: 'waiting', error: 'the agent is away' });
			expect(retryQueued(undefined, at)).toBe(0);
			at = new Date(at.getTime() + queueBackoffMs(i));
			expect(retryQueued(undefined, at)).toBe(1);
		}
		postponeQueued('k3', 'still away', undefined, at);
		// regression: it waited for the next start of the panel, which may be months away
		const later = (min: number) => new Date(at.getTime() + min * 60_000);
		expect(retryQueued(undefined, later(59))).toBe(0);
		expect(retryQueued(undefined, later(60))).toBe(1);
		expect(runs).toBe(QUEUE_MAX_ATTEMPTS + 1);
		postponeQueued('k3', 'still away', undefined, later(60));
		expect(resumeQueueOnBoot(undefined, later(61))).toBe(1);
	});

	it('keeps an entry its handler says must still wait, and starts one left half-started at boot', () => {
		let busy = true;
		const started: string[] = [];
		registerQueueHandler('busy', z.object({ id: z.string() }), ({ id }) => {
			if (busy) return 'wait';
			started.push(id);
			return 'started';
		});
		enqueue('deploy:site:blog', 'busy', { id: 'blog' });
		expect(startQueued('deploy:site:blog')).toBe(false);
		expect(state.db!.select().from(jobQueue).get()).toMatchObject({
			status: 'waiting',
			attempts: 0
		});
		// the panel stopped while the entry was being started
		state.db!.update(jobQueue).set({ status: 'starting' }).run();
		busy = false;
		restart();
		expect(resumeQueueOnBoot()).toBe(1);
		expect(started).toEqual(['blog']);
		expect(isQueued('deploy:site:blog')).toBe(true);
	});

	it('drops an entry whose parameters do not fit its handler', () => {
		const started: unknown[] = [];
		registerQueueHandler(
			'strict',
			z.object({ id: z.string() }).strict(),
			(p) => void started.push(p)
		);
		enqueue('k', 'strict', { id: 1 });
		expect(resumeQueueOnBoot()).toBe(0);
		expect(started).toEqual([]);
		expect(isQueued('k')).toBe(false);
	});
});
