// Checking a repository and repairing it.
import { repo, runBackup, done, made, fakeAgent, addDatabase } from './backups-testing.js';
import { resetTurns } from '#lib/server/platform/turns.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetJobs } from '#lib/server/platform/jobs.js';
import { stopScheduler } from '#lib/server/platform/scheduler.js';
import { getSetStatus } from './backup-sets.js';
import { connectRepo, repairRepo, REPAIRS } from '#lib/server/backup/backup-connect.js';
import { getPlan, setPlan } from '#lib/server/backup/backup-selection.js';
import { lastRun, listRuns, partsOf } from '#lib/server/backup/backup-runs.js';
import { runCheck, checkHints } from '#lib/server/backup/backup-check.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import type { Db } from '#lib/server/db/index.js';
import { testDb } from '#lib/server/db/db-testing.js';

describe('check and repair', () => {
	let db: Db;
	beforeEach(() => {
		db = testDb();
		resetJobs();
		resetTurns();
		stopScheduler();
	});
	afterEach(() => stopScheduler());

	// regression: a check could only say "repair the index" in its log; the administrator had
	// to run restic in a shell with a password the panel does not show
	it('repairs a repository by what the check said, and says in the check what to do', async () => {
		const calls: { op: string; params: unknown }[] = [];
		const inner = fakeAgent(calls);
		const agent: AgentLike = {
			call: (op, params, options) => {
				if (op === 'restic.repair') {
					calls.push({ op, params });
					return Promise.resolve({ ok: true } as never);
				}
				if (op === 'restic.check')
					return Promise.resolve({
						ok: true,
						errors: 0,
						suggestPrune: true,
						suggestRepairIndex: true
					} as never);
				return inner.call(op, params, options);
			}
		};
		const { repo: saved } = await connectRepo(repo, '', { db, agent });
		await done(runCheck('manual', { db, agent, repoIds: [saved.id] }));
		const check = lastRun('check', db);
		expect([check?.status, check?.error]).toEqual(['warning', null]);
		expect(check?.log).toContain('Depoyu onar › Dizini yeniden oluştur');
		expect(check?.log).toContain('Depoyu onar › Kullanılmayan veriyi temizle');
		expect(checkHints({ errors: 2, suggestPrune: false, suggestRepairIndex: false })).toEqual([
			expect.stringContaining('Depoda 2 hata bulundu')
		]);
		expect(checkHints({ errors: 0, suggestPrune: false, suggestRepairIndex: false })).toEqual([]);

		calls.length = 0;
		for (const what of REPAIRS)
			expect((await done(repairRepo(saved, what, { db, agent }))).status).toBe('ok');
		expect(calls.filter((c) => c.op.startsWith('restic.')).map((c) => [c.op, c.params])).toEqual([
			['restic.repair', { repo: saved.spec, what: 'index' }],
			['restic.forget-snapshots', { repo: saved.spec, snapshots: [], prune: true }],
			// regression: without the index first, whole files were left out of the backups
			['restic.repair', { repo: saved.spec, what: 'index' }],
			['restic.repair', { repo: saved.spec, what: 'snapshots' }],
			['restic.snapshot-list', { repo: saved.spec, tags: [] }]
		]);
	});

	it('writes no backup again when the index could not be built', async () => {
		const asked: string[] = [];
		const inner = fakeAgent([]);
		const agent: AgentLike = {
			call: (op, params, options) => {
				if (op !== 'restic.repair') return inner.call(op, params, options);
				asked.push((params as { what: string }).what);
				return Promise.reject(new Error('repair index failed'));
			}
		};
		const { repo: saved } = await connectRepo(repo, '', { db, agent });
		expect((await done(repairRepo(saved, 'snapshots', { db, agent }))).status).toBe('failed');
		expect(asked).toEqual(['index']);
	});

	// regression: the repaired snapshots have new ids; the backup fell to pieces
	it('keeps the parts of a backup together when a repair writes them again', async () => {
		const calls: { op: string; params: unknown }[] = [];
		const inner = fakeAgent(calls, new Set(), false);
		const again = (id: string) => `f${id.slice(1)}`;
		const agent: AgentLike = {
			call: (op, params, options) => {
				if (op !== 'restic.repair') return inner.call(op, params, options);
				if ((params as { what: string }).what !== 'snapshots')
					return Promise.resolve({ ok: true } as never);
				made.set(
					calls,
					made
						.get(calls)!
						.map((s) =>
							s.tags.includes('manifest') ? s : { ...s, id: again(s.id), original: s.id }
						)
				);
				return Promise.resolve({ ok: true } as never);
			}
		};
		const { repo: saved } = await connectRepo(repo, '', { db, agent });
		setPlan({ ...getPlan(db), includeDocker: false }, db);
		addDatabase(db);
		expect((await done(runBackup('manual', { db, agent }))).status).toBe('ok');
		const files = made.get(calls)!.find((s) => s.tags.includes('files'))!.id;
		const [dump] = partsOf(saved.id, files, db)!;
		await done(repairRepo(saved, 'snapshots', { db, agent }));
		expect(partsOf(saved.id, files, db)).toBeNull();
		expect(partsOf(saved.id, again(files), db)).toEqual(new Set([again(dump)]));
		// it lost data: no whole backup any more
		expect(getSetStatus(saved.id, again(files), db)).toBe('partial');
		expect(listRuns(10, db).find((r) => r.kind === 'db:db1')?.snapshotId).toBe(again(dump));
	});

	// regression: only the log of the job said so
	it('says in the record of a check that the rehearsal could not be done', async () => {
		const inner = fakeAgent([]);
		const agent: AgentLike = {
			call: (op, params, options) =>
				op === 'restic.check'
					? Promise.resolve({
							ok: true,
							errors: 0,
							suggestPrune: false,
							suggestRepairIndex: false
						} as never)
					: op === 'restic.snapshot-list'
						? Promise.reject(new Error('repository away'))
						: inner.call(op, params, options)
		};
		const { repo: saved } = await connectRepo(repo, '', { db, agent });
		await done(runCheck('manual', { db, agent, repoIds: [saved.id] }));
		const check = lastRun('check', db);
		expect(check?.status).toBe('warning');
		expect(check?.log).toContain('rehearsal not done: repository away');
	});

	// regression: a rehearsal that left something out closed the check as a success
	it('does not call a check a success whose rehearsal left something out', async () => {
		const agent: AgentLike = {
			call: (op, params, options) =>
				op === 'restic.check'
					? Promise.resolve({
							ok: true,
							errors: 0,
							suggestPrune: false,
							suggestRepairIndex: false
						} as never)
					: fakeAgent([]).call(op, params, options)
		};
		const { repo: saved } = await connectRepo(repo, '', { db, agent });
		const untried = ['the dump of shop was not loaded: only 1 GB are free'];
		const left = ['the dump of cache was not loaded: an engine without a trial'];
		const practise = () =>
			Promise.resolve({ filesId: 'f', problems: [], untried, left, checked: ['panel database'] });
		await done(runCheck('manual', { db, agent, repoIds: [saved.id], practise }));
		const check = lastRun('check', db);
		expect(check?.status).toBe('partial');
		expect(check?.error).toContain(untried[0]);
		expect(check?.log).toContain(untried[0]);
		untried.length = 0;
		await done(runCheck('manual', { db, agent, repoIds: [saved.id], practise }));
		// what no rehearsal can load is on record, and no reason for a notice every week
		expect(lastRun('check', db)).toMatchObject({ status: 'ok', error: null });
		expect(lastRun('check', db)?.log).toContain(left[0]);
	});
});
