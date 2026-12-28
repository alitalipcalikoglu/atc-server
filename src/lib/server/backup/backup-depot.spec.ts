// A repository on a backup server that refuses to delete.
import { done, fakeAgent, made, runBackup } from './backups-testing.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentLike } from '#lib/server/agent/client.js';
import { connectRepo, openRepo, repairRepo } from '#lib/server/backup/backup-connect.js';
import { getRepo, undeletable } from '#lib/server/backup/backup-repos.js';
import { getPlan, setPlan } from '#lib/server/backup/backup-selection.js';
import { listRuns } from '#lib/server/backup/backup-runs.js';
import { forgetSnapshots } from '#lib/server/backup/backup-snapshots.js';
import { testDb } from '#lib/server/db/db-testing.js';
import type { Db } from '#lib/server/db/index.js';
import { resetJobs } from '#lib/server/platform/jobs.js';
import { stopScheduler } from '#lib/server/platform/scheduler.js';
import { resetTurns } from '#lib/server/platform/turns.js';
import type { ResticRepo } from '#lib/shared/agent/ops.js';

const depot: ResticRepo = {
	kind: 'rest',
	url: 'https://depo.example.com/web1',
	user: 'web1',
	secret: 's',
	undeletable: 'no',
	password: 'x'.repeat(12)
};

describe('a repository that cannot be deleted from here', () => {
	let db: Db;
	let refuses: boolean;
	let calls: { op: string; params: unknown }[];
	let agent: AgentLike;
	beforeEach(() => {
		db = testDb();
		resetJobs();
		resetTurns();
		refuses = true;
		calls = [];
		const inner = fakeAgent(calls);
		agent = {
			call: async (op, params, o) => {
				const answer = await inner.call(op, params, o);
				return op === 'restic.init' || op === 'restic.open'
					? { ...(answer as object), mount: null, appendOnly: refuses }
					: (answer as never);
			}
		} as AgentLike;
	});
	afterEach(() => stopScheduler());

	it('is backed up to, and nothing in it is let go of', async () => {
		const { repo } = await connectRepo(depot, '', { db, agent });
		expect(undeletable(repo.spec)).toBe('yes');
		setPlan({ ...getPlan(db), includeDocker: false }, db);
		for (let i = 0; i < 3; i++)
			expect(await done(runBackup('manual', { db, agent, repoIds: [repo.id] }))).toMatchObject({
				status: 'ok'
			});
		expect(made.get(calls)?.length).toBeGreaterThan(2);
		expect(calls.filter((c) => c.op.startsWith('restic.forget'))).toEqual([]);
		expect(listRuns(200, db).find((r) => r.kind === 'forget')).toMatchObject({ status: 'ok' });
		// nor by hand
		expect(() => forgetSnapshots(repo, ['a'], { db, agent })).toThrow('silinemez');
		expect(() => repairRepo(repo, 'prune', { db, agent })).toThrow('silinemez');
	});

	it('is told apart from one that stopped refusing, and that one is not cleaned up either', async () => {
		const { repo } = await connectRepo(depot, '', { db, agent });
		refuses = false;
		await openRepo(repo, { db, agent });
		const now = getRepo(repo.id, db)!;
		expect(undeletable(now.spec)).toBe('lost');
		expect(() => forgetSnapshots(now, ['a'], { db, agent })).toThrow('silinemez');
		// asked again, it is not taken for one that never refused
		await openRepo(now, { db, agent });
		expect(undeletable(getRepo(repo.id, db)!.spec)).toBe('lost');
		refuses = true;
		await openRepo(getRepo(repo.id, db)!, { db, agent });
		expect(undeletable(getRepo(repo.id, db)!.spec)).toBe('yes');
	});

	it('that always let backups be deleted is one like any other', async () => {
		refuses = false;
		const { repo } = await connectRepo(depot, '', { db, agent });
		await openRepo(repo, { db, agent });
		expect(undeletable(getRepo(repo.id, db)!.spec)).toBe('no');
		expect((await done(forgetSnapshots(repo, ['a'], { db, agent }))).status).toBe('ok');
	});
});
