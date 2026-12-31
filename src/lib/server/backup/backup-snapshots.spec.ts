// Listing the snapshots of a repository and deleting some.
import { repo, done, fakeAgent } from './backups-testing.js';
import { resetTurns } from '#lib/server/platform/turns.js';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { backupSet } from '#lib/server/db/schema.js';
import { resetJobs } from '#lib/server/platform/jobs.js';
import { stopScheduler } from '#lib/server/platform/scheduler.js';
import { ListTooLong, snapshotBytes } from './snapshot-list.js';
import { getSetStatus, recordSet, setsOfRepo } from './backup-sets.js';
import { connectRepo } from '#lib/server/backup/backup-connect.js';
import {
	forgetSnapshots,
	findSnapshot,
	listForPage,
	listSnapshots
} from '#lib/server/backup/backup-snapshots.js';
import { keepWholeBackups } from '#lib/server/backup/retention-run.js';
import { getPlan } from '#lib/server/backup/backup-plan.js';
import { listRuns, partsOf } from '#lib/server/backup/backup-runs.js';
import { inTurn } from '#lib/server/backup/repo-turn.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { listRepos } from './backup-repos.js';
import type { Db } from '#lib/server/db/index.js';
import { testDb } from '#lib/server/db/db-testing.js';

describe('the snapshots of a repository', () => {
	let db: Db;
	beforeEach(() => {
		db = testDb();
		resetJobs();
		resetTurns();
		stopScheduler();
	});
	afterEach(() => stopScheduler());

	// regression: the page read `--latest 200` (200 of each path, in one answer) and an action looked
	// its snapshot up in that list: an old one seemed gone, a big list did not fit an answer
	it('lists every snapshot of a filter from the pages the agent sends, newest first', async () => {
		const calls: { op: string; params: unknown }[] = [];
		await connectRepo(repo, '', { db, agent: fakeAgent(calls) });
		const snap = (i: number) => ({
			id: `${i.toString(16).padStart(8, '0')}${'a'.repeat(56)}`,
			shortId: i.toString(16).padStart(8, '0'),
			time: new Date(Date.UTC(2026, 0, 1) + ((i * 7) % 1300) * 60_000).toISOString(),
			hostname: 'me',
			paths: [`/srv/${i}`],
			tags: i % 2 ? ['files'] : ['db', 'db:x'],
			summary: null
		});
		const seen: unknown[] = [];
		const agent: AgentLike = {
			call: ((op: string, params: unknown, o?: { onEvent?: (e: string, d: unknown) => void }) => {
				seen.push({ op, params });
				if (op === 'restic.snapshot') {
					const id = (params as { id: string }).id;
					const one = Array.from({ length: 1300 }, (_, i) => snap(i)).find((s) =>
						s.id.startsWith(id)
					);
					return Promise.resolve({ snapshot: one ?? null });
				}
				const list = Array.from({ length: 1300 }, (_, i) => snap(i)).filter((s) =>
					(params as { tags: string[] }).tags.every((t) => s.tags.includes(t))
				);
				for (let i = 0; i < list.length; i += 300)
					o?.onEvent?.('progress', { snapshots: list.slice(i, i + 300) });
				return Promise.resolve({ count: list.length });
			}) as AgentLike['call']
		};
		const r = listRepos(db)[0];
		const files = await listSnapshots(r, ['files'], { db, agent });
		expect(files).toHaveLength(650);
		expect(files.every((s) => s.tags.includes('files'))).toBe(true);
		expect(files.map((s) => s.time)).toEqual([...files.map((s) => s.time)].sort().reverse());
		expect(seen.at(-1)).toMatchObject({ op: 'restic.snapshot-list', params: { tags: ['files'] } });
		// the oldest one is found by its id, not looked for in a list
		expect((await findSnapshot(r, snap(1299).shortId, { db, agent }))?.id).toBe(snap(1299).id);
		expect(await findSnapshot(r, 'ffffffff', { db, agent })).toBeNull();
	});

	it('forgets chosen snapshots in chunks, prunes once and records a forget run', async () => {
		const calls: { op: string; params: unknown }[] = [];
		await connectRepo(repo, '', { db, agent: fakeAgent(calls) });
		calls.length = 0;
		const ids = Array.from({ length: 150 }, (_, i) => `${i.toString(16).padStart(8, '0')}abcdef00`);
		const job = await done(forgetSnapshots(listRepos(db)[0], ids, { db, agent: fakeAgent(calls) }));
		expect(job.status).toBe('ok');
		const forget = calls.filter((c) => c.op === 'restic.forget-snapshots');
		expect(forget.map((c) => (c.params as { snapshots: string[] }).snapshots.length)).toEqual([
			100, 50
		]);
		expect(forget.map((c) => (c.params as { prune: boolean }).prune)).toEqual([false, true]);
		expect(job.lines.at(-1)).toBe('removed 150 snapshots');
		expect(listRuns(5, db).map((r) => [r.kind, r.status, r.log])).toEqual([
			['forget', 'ok', 'removed 150 snapshots']
		]);
	});

	// regression: backups that lost a part were marked only after the last group; a group that failed left
	// those of the groups before it marked whole
	it('marks a backup partial with the group that took a part of it', async () => {
		const id = (n: number) => `${n.toString(16).padStart(8, '0')}abcdef00`;
		const calls: { op: string; params: unknown }[] = [];
		const base = fakeAgent(calls);
		const { repo: r } = await connectRepo(repo, '', { db, agent: base });
		// one part in the first group; the file snapshot of `late` is only in the second
		recordSet(r.id, id(900), [id(0)], 'ok', db);
		recordSet(r.id, id(120), [id(1)], 'ok', db);
		recordSet(r.id, id(901), [id(130)], 'ok', db);
		let groups = 0;
		const left = [900, 120, 901].map((n) => ({
			id: id(n),
			shortId: id(n).slice(0, 8),
			time: '2026-12-01T00:00:00Z',
			hostname: 'h',
			paths: [],
			tags: ['files'],
			summary: null
		}));
		const agent = {
			call: (op: string, params: unknown, o?: { onEvent?: (e: string, d: unknown) => void }) => {
				if (op === 'restic.forget-snapshots' && ++groups === 2)
					return Promise.reject(new Error('repository locked'));
				if (op === 'restic.snapshot-list') {
					o?.onEvent?.('progress', { snapshots: left });
					return Promise.resolve({ count: left.length });
				}
				return base.call(op as never, params as never, o);
			}
		} as AgentLike;
		const ids = Array.from({ length: 150 }, (_, i) => id(i));
		const job = await done(forgetSnapshots(r, ids, { db, agent }));
		expect(job.status).toBe('failed');
		expect(getSetStatus(r.id, id(900), db)).toBe('partial');
		expect(getSetStatus(r.id, id(120), db)).toBe('partial');
		// what the failed group did is read from the repository: this part is gone too
		expect(getSetStatus(r.id, id(901), db)).toBe('partial');
	});

	// regression: past the limit the page said "could not be read", and nothing else worked either
	it('a repository too big for the page says so; retention goes on working on it', async () => {
		const base = fakeAgent([]);
		const { repo: r } = await connectRepo(repo, '', { db, agent: base });
		// each names folders of its own: some 80 MB with the figures' share, less without
		const count = 125_000;
		const agent = {
			call: (op: string, params: unknown, o?: { onEvent?: (e: string, d: unknown) => void }) => {
				if (op !== 'restic.snapshot-list') return base.call(op as never, params as never, o);
				for (let i = 0; i < count; i += 1000)
					o?.onEvent?.('progress', {
						snapshots: Array.from({ length: 1000 }, (_, n) => ({
							id: `${(i + n).toString(16).padStart(8, '0')}abcdef00`,
							shortId: 'x',
							time: '2026-12-01T00:00:00Z',
							hostname: 'elsewhere',
							paths: ['/srv'],
							tags: ['files'],
							summary: { totalBytesProcessed: 1, totalFilesProcessed: 1, dataAdded: 1 }
						}))
					});
				return Promise.resolve({ count });
			}
		} as AgentLike;
		const start = snapshotBytes();
		await expect(listForPage(r, { db, agent })).rejects.toBeInstanceOf(ListTooLong);
		const kept = await keepWholeBackups(r, getPlan(db).policy, false, {
			db,
			a: agent,
			signal: new AbortController().signal,
			emit: () => undefined
		});
		expect(kept.removed).toBe(0);
		expect(snapshotBytes()).toBe(start);
	}, 60_000);

	// regression: when the repository did not answer after such a failure either, the backup went on
	// looking whole
	it('does not call a backup whole while nobody knows what a failed deletion left', async () => {
		const base = fakeAgent([]);
		const { repo: r } = await connectRepo(repo, '', { db, agent: base });
		recordSet(r.id, 'files1', ['part1'], 'ok', db);
		recordSet(r.id, 'files2', ['part2'], 'ok', db);
		let answers = false;
		const row = (id: string) => ({
			...{ id, shortId: id, time: '2026-12-01T00:00:00Z', hostname: 'h', paths: [], tags: [] },
			summary: null
		});
		const agent = {
			call: (op: string, params: unknown, o?: { onEvent?: (e: string, d: unknown) => void }) => {
				if (op === 'restic.forget-snapshots')
					return Promise.reject(new Error('input/output error'));
				if (op !== 'restic.snapshot-list') return base.call(op as never, params as never, o);
				if (!answers) return Promise.reject(new Error('input/output error'));
				// the first part went before the error, the second did not
				o?.onEvent?.('progress', { snapshots: ['files1', 'files2', 'part2'].map(row) });
				return Promise.resolve({ count: 3 });
			}
		} as AgentLike;
		const job = await done(forgetSnapshots(r, ['part1', 'part2'], { db, agent }));
		expect(job.status).toBe('failed');
		for (const files of ['files1', 'files2']) {
			expect(getSetStatus(r.id, files, db)).toBeNull();
			expect(setsOfRepo(r.id, db).get(files)?.status).toBeNull();
		}
		// regression: a backup that begins and ends while the list is read is not in it; its parts must not
		// look let go of
		answers = true;
		const slow = {
			call: async (op: string, params: unknown, o?: never) => {
				const answer = await agent.call(op as never, params as never, o);
				if (op === 'restic.snapshot-list')
					await inTurn(
						r,
						() => undefined,
						new AbortController().signal,
						() => {
							recordSet(r.id, 'files3', ['part3'], 'ok', db);
							return Promise.resolve();
						}
					);
				await new Promise((done) => setTimeout(done, 5));
				return answer;
			}
		} as unknown as AgentLike;
		await listForPage(r, { db, agent: slow });
		expect(getSetStatus(r.id, 'files3', db)).toBe('ok');
		expect(partsOf(r.id, 'files3', db)?.size).toBe(1);
		expect(getSetStatus(r.id, 'files1', db)).toBeNull();
		db.delete(backupSet).where(eq(backupSet.filesId, 'files3')).run();
		// nothing in between: the page's list settles it
		await listForPage(r, { db, agent });
		expect(getSetStatus(r.id, 'files1', db)).toBe('partial');
		expect(getSetStatus(r.id, 'files2', db)).toBe('ok');
	});
});
