import { beforeEach, describe, expect, it } from 'vitest';
import {
	HeavyQueueFullError,
	HEAVY_QUEUE_MAX,
	heavyJobs,
	HEAVY_JOB_MAX,
	isHeavyJob,
	waitWithoutPlace
} from './heavy-jobs.js';
import {
	handOver,
	cancelJob,
	getJob,
	JOB_MAX_CHARS,
	JOB_MAX_LINE_CHARS,
	JOB_MAX_LINES,
	JobConflictError,
	observeJob,
	resetJobs,
	saveUnsavedEnds,
	setJobStore,
	jobHooks,
	runningJob,
	startAnyJob as startJob,
	untilDone,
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

	// regression: the first to start was the first to be forgotten, however long it had run
	it('forgets the jobs that ended first, not those that began first', async () => {
		let end = (): void => undefined;
		const long = startJob('long', () => new Promise<void>((r) => (end = r)));
		const first = startJob('t0', () => Promise.resolve());
		await new Promise((r) => setTimeout(r, 5));
		for (let i = 1; i < 20; i++) startJob(`t${i}`, () => Promise.resolve());
		await new Promise((r) => setTimeout(r, 5));
		end();
		await tick();
		startJob('last', () => Promise.resolve());
		await tick();
		expect(getJob(long.id)?.status).toBe('ok');
		expect(getJob(first.id)).toBeUndefined();
	});

	// a build of Astro wrote `[34m├─[39m` into the job window
	it('keeps the text of a coloured line, not its codes', async () => {
		const job = startJob('t', (emit) => {
			emit('\u001b[2m02:16:55\u001b[22m \u001b[32m✓ Completed\u001b[39m [build] ok');
			return Promise.resolve();
		});
		await tick();
		expect(getJob(job.id)!.lines).toEqual(['02:16:55 ✓ Completed [build] ok']);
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

	it('hands the kept lines over as one list to an observer that asks for it', async () => {
		let release: () => void = () => {};
		const job = startJob('t', async (emit) => {
			emit('one');
			emit('two');
			await new Promise<void>((r) => (release = r));
			emit('three');
		});
		await tick();
		const seen: JobEvent[] = [];
		const lists: (readonly string[])[] = [];
		const stop = observeJob(
			job.id,
			(e) => seen.push(e),
			(lines) => lists.push(lines)
		)!;
		expect(lists).toEqual([['one', 'two']]);
		expect(seen).toEqual([]);
		release();
		await tick();
		expect(seen.map((e) => (e.type === 'line' ? e.line : e.type))).toEqual(['three', 'end']);
		// a copy of the list: lines the job drops later stay in what was handed over
		expect(lists[0]).toEqual(['one', 'two']);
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
	// builds, backups and pulls started together all loaded the disk and CPU at once
	it('runs at most a few heavy jobs at once, the rest in order; work inside one never waits', async () => {
		expect(isHeavyJob('deploy:app:shop')).toBe(true);
		expect(isHeavyJob('backup.run')).toBe(true);
		// regression: a database version change (image pull, dump, restore) ran outside the limit
		expect(isHeavyJob('db.update:pg')).toBe(true);
		expect(isHeavyJob('caddy.cert:x')).toBe(false);
		const gates: (() => void)[] = [];
		let running = 0;
		let most = 0;
		const heavy = (n: number) =>
			startJob(`docker.pull:img${n}`, async () => {
				running++;
				most = Math.max(most, running);
				await new Promise<void>((r) => gates.push(r));
				running--;
			});
		const all = [1, 2, 3, 4].map(heavy);
		for (let i = 0; i < 5; i++) await tick();
		expect(most).toBe(HEAVY_JOB_MAX);
		expect(getJob(all[3].id)!.lines[0]).toMatch(/^waiting/);
		// a heavy job started inside a running one does not wait for a slot
		let inner = false;
		const parent = startJob('store.update:x', async () => {
			const child = startJob('backup.run', () => {
				inner = true;
				return Promise.resolve();
			});
			await new Promise((r) => setTimeout(r, 5));
			return child.id;
		});
		// regression: going back to a release waited for the end of two backups
		let back = false;
		startJob('deploy:app:down', () => Promise.resolve((back = true)), { urgent: true });
		for (let i = 0; i < 5; i++) await tick();
		expect(back).toBe(true);
		while (gates.length) {
			gates.shift()!();
			for (let i = 0; i < 5; i++) await tick();
		}
		await new Promise((r) => setTimeout(r, 20));
		expect(all.map((j) => getJob(j.id)!.status)).toEqual(['ok', 'ok', 'ok', 'ok']);
		expect(getJob(parent.id)!.status).toBe('ok');
		expect(inner).toBe(true);
		expect(most).toBe(HEAVY_JOB_MAX);
	});

	// regression: a backup that only waited for another one kept a place, and with both places held by
	// backups every deploy waited for hours
	it('gives its place away while it waits for another turn, and asks for it again after', async () => {
		const open: (() => void)[] = [];
		const hold = () => new Promise<void>((r) => open.push(r));
		const ran: string[] = [];
		const busy = startJob('backup.run', hold);
		const waits = startJob('backup.restore', async (emit, signal) => {
			await waitWithoutPlace(emit, signal, hold);
			ran.push('restore');
		});
		const deploy = startJob('deploy:app:shop', () => Promise.resolve(ran.push('deploy')));
		for (let i = 0; i < 6; i++) await tick();
		expect(getJob(deploy.id)!.status).toBe('ok');
		expect(getJob(waits.id)!.status).toBe('running');
		expect(heavyJobs()).toEqual({ running: 1, waiting: 0 });
		open[1]();
		for (let i = 0; i < 6; i++) await tick();
		expect(ran).toEqual(['deploy', 'restore']);
		open[0]();
		for (let i = 0; i < 6; i++) await tick();
		expect(getJob(busy.id)!.status).toBe('ok');
		expect(heavyJobs()).toEqual({ running: 0, waiting: 0 });
	});

	// regression: what a heavy job started and did not wait for never asked for a place, even hours
	// after that job had ended
	it('is part of a heavy job only until that one ends', async () => {
		const open: (() => void)[] = [];
		const hold = () => new Promise<void>((r) => open.push(r));
		let later = (): void => undefined;
		const ended = startJob('store.update:x', () => {
			void new Promise<void>((r) => (later = r)).then(() => startJob('docker.pull:left', hold));
			return Promise.resolve();
		});
		for (let i = 0; i < 4; i++) await tick();
		expect(getJob(ended.id)!.status).toBe('ok');
		later();
		for (let i = 0; i < 4; i++) await tick();
		expect(heavyJobs().running).toBe(1);
		open[0]();
		for (let i = 0; i < 4; i++) await tick();
		expect(heavyJobs().running).toBe(0);
	});

	// database dumps, prunes, app scripts and runtime installs ran beside the heavy jobs unlimited
	it('counts dumps, restores, prunes, scripts and runtime installs as heavy', () => {
		for (const kind of [
			'db.dump:1',
			'db.restore:1',
			'backup.forget',
			'backup.wipe',
			'backup.repair',
			'app.script:7',
			'runtime.install'
		])
			expect(isHeavyJob(kind)).toBe(true);
		expect(isHeavyJob('db.password:1')).toBe(false);
	});

	// a burst of pushes queued heavy jobs without limit
	it('refuses a heavy job when the line of waiting ones is full', async () => {
		const gates: (() => void)[] = [];
		const hold = () => new Promise<void>((r) => gates.push(r));
		for (let n = 0; n < HEAVY_JOB_MAX + HEAVY_QUEUE_MAX; n++) startJob(`docker.pull:q${n}`, hold);
		// refused in the same turn: the burst is counted before any of it is in line
		expect(() => startJob('docker.pull:one-more', hold)).toThrow(HeavyQueueFullError);
		await tick();
		expect(heavyJobs()).toEqual({ running: HEAVY_JOB_MAX, waiting: HEAVY_QUEUE_MAX });
		// light jobs are not in the line
		expect(() => startJob('caddy.cert:x', () => Promise.resolve())).not.toThrow();
		while (gates.length || heavyJobs().running) {
			gates.shift()?.();
			await tick();
		}
	});

	// app delete, locale, dependency check and VPN apply waited in the request for minutes
	it('hands slow work over to the job window, answers quick work in the request', async () => {
		expect(
			await handOver(
				startJob('quick', () => Promise.resolve()),
				50
			)
		).toEqual({});
		await expect(
			handOver(
				startJob('broken', () => Promise.reject(new Error('no'))),
				50
			)
		).rejects.toThrow('no');
		let finish = (): void => undefined;
		const slow = startJob('slow', () => new Promise<void>((r) => (finish = r)));
		expect(await handOver(slow, 20)).toEqual({ jobId: slow.id, inTray: true });
		finish();
		await tick();
	});

	it('lets a waiting heavy job be stopped before it starts', async () => {
		const gates: (() => void)[] = [];
		for (let n = 0; n < HEAVY_JOB_MAX; n++)
			startJob(`docker.pull:i${n}`, () => new Promise<void>((r) => gates.push(r)));
		let ran = false;
		const waiting = startJob(
			'docker.pull:late',
			() => {
				ran = true;
				return Promise.resolve();
			},
			{ cancellable: true }
		);
		await tick();
		expect(cancelJob(waiting.id)).toBe(true);
		await tick();
		expect(getJob(waiting.id)).toMatchObject({ status: 'failed', error: JOB_STOPPED });
		for (const g of gates) g();
		await new Promise((r) => setTimeout(r, 10));
		expect(ran).toBe(false);
	});

	// a stop that came before the job got in line was missed: the abort listener was added to a
	// signal already aborted, so the job waited and later ran
	it('never starts a job stopped before it got in line', async () => {
		const gates: (() => void)[] = [];
		for (let n = 0; n < HEAVY_JOB_MAX; n++)
			startJob(`docker.pull:i${n}`, () => new Promise<void>((r) => gates.push(r)));
		const ran: string[] = [];
		const heavy = startJob('docker.pull:late', () => (ran.push('heavy'), Promise.resolve()), {
			cancellable: true
		});
		const light = startJob('t', () => (ran.push('light'), Promise.resolve()), {
			cancellable: true
		});
		// the same turn they were started in
		cancelJob(heavy.id);
		cancelJob(light.id);
		await tick();
		for (const g of gates) g();
		await new Promise((r) => setTimeout(r, 10));
		expect(ran).toEqual([]);
		expect(getJob(heavy.id)).toMatchObject({ status: 'failed', error: JOB_STOPPED });
		expect(getJob(light.id)).toMatchObject({ status: 'failed', error: JOB_STOPPED });
		expect(heavyJobs()).toEqual({ running: 0, waiting: 0 });
	});

	// a build printing a minified bundle or a progress bar without newlines held megabytes per job
	it('caps the log by size as well as by lines', async () => {
		const job = startJob('t', (emit) => {
			emit('x'.repeat(100_000));
			for (let i = 0; i < 500; i++) emit(`${i} ${'y'.repeat(1000)}`);
			return Promise.resolve();
		});
		await tick();
		const done = getJob(job.id)!;
		const size = done.lines.reduce((n, l) => n + l.length, 0);
		expect(size).toBeLessThanOrEqual(JOB_MAX_CHARS);
		expect(done.lines.every((l) => l.length <= JOB_MAX_LINE_CHARS + 2)).toBe(true);
		expect(done.lines.at(-1)).toMatch(/^499 /);
		expect(done.dropped + done.lines.length).toBe(501);
	});

	it('waits for a job to end when the caller must know how it went', async () => {
		await expect(untilDone(() => startJob('t', () => Promise.resolve(7)))).resolves.toBe(7);
		await expect(
			untilDone(() => startJob('t', () => Promise.reject(new Error('repo locked'))))
		).rejects.toThrow('repo locked');
		const blocker = startJob('x', () => new Promise(() => undefined), { exclusive: true });
		await expect(
			untilDone(() => startJob('x', () => Promise.resolve(), { exclusive: true }))
		).rejects.toBeInstanceOf(JobConflictError);
		expect(blocker.status).toBe('running');
	});
});

// regression: an end that could not be written left the row `running`, so a job that went
// well showed as interrupted after the next start; a hook that threw kept the next deploy in the
// line from starting. Neither left a line anywhere.
describe('the record of a job when the database cannot be written', () => {
	const settle = () => new Promise((r) => setTimeout(r, 20));

	it('writes the end again until it is taken', async () => {
		resetJobs();
		const ends: string[] = [];
		let refuse = 2;
		setJobStore({
			insert: () => undefined,
			append: () => undefined,
			finish: (job) => {
				if (refuse-- > 0) throw new Error('database is locked');
				ends.push(`${job.id} ${job.status}`);
			},
			get: () => undefined,
			list: () => []
		});
		try {
			const job = startJob('test.end', () => Promise.resolve({ fine: true }));
			await settle();
			expect(job.status).toBe('ok');
			expect(ends).toEqual([]);
			saveUnsavedEnds();
			expect(ends).toEqual([]);
			saveUnsavedEnds();
			expect(ends).toEqual([`${job.id} ok`]);
			// taken: nothing is written twice
			saveUnsavedEnds();
			expect(ends).toHaveLength(1);
		} finally {
			setJobStore(null);
			resetJobs();
		}
	});

	// regression: a job whose first write was refused never got a record, and lines of a refused write
	// were gone from the log
	it('writes the record and the lines later when the database refused them', async () => {
		resetJobs();
		const kept = { jobs: [] as string[], lines: [] as string[], ends: [] as string[] };
		let refuse = true;
		const take = (fn: () => void) => () => {
			if (refuse) throw new Error('database is locked');
			fn();
		};
		setJobStore({
			insert: (j) => take(() => kept.jobs.push(j.id))(),
			append: (_id, from, lines) =>
				take(() => {
					expect(from).toBe(kept.lines.length);
					kept.lines.push(...lines);
				})(),
			finish: (j) => take(() => kept.ends.push(j.id))(),
			get: () => undefined,
			list: () => []
		});
		try {
			const job = startJob('test.refused', (emit) => {
				emit('one');
				emit('two');
				return Promise.resolve();
			});
			await settle();
			expect(kept).toEqual({ jobs: [], lines: [], ends: [] });
			refuse = false;
			saveUnsavedEnds();
			expect(kept).toEqual({ jobs: [job.id], lines: ['one', 'two'], ends: [job.id] });
		} finally {
			setJobStore(null);
			resetJobs();
		}
	});

	it('goes on when what follows a job throws, also later', async () => {
		resetJobs();
		const seen: string[] = [];
		const later = (() => Promise.reject(new Error('hook broke later'))) as unknown as () => void;
		const hooks: ((j: { kind: string }) => void)[] = [
			() => {
				throw new Error('hook broke');
			},
			// one that fails later: what it returns is looked at although nothing waits for it
			later,
			(j: { kind: string }) => void seen.push(j.kind)
		];
		jobHooks.finished.push(...hooks);
		try {
			const job = startJob('test.hooks', () => Promise.resolve());
			await settle();
			expect(job.status).toBe('ok');
			expect(seen).toEqual(['test.hooks']);
		} finally {
			for (const h of hooks) jobHooks.finished.splice(jobHooks.finished.indexOf(h), 1);
			resetJobs();
		}
	});
});
