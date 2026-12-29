// Which backups retention keeps, and the list of parts it goes by.
import {
	order,
	repo,
	runBackup,
	done,
	snapOf,
	made,
	fakeAgent,
	addDatabase
} from './backups-testing.js';
import { ownHostnames, rememberHostname } from '#lib/server/host/own-hostnames.js';
import { resetTurns } from '#lib/server/platform/turns.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hostname } from 'node:os';
import type { ResticSnapshot } from '#lib/shared/agent/ops.js';
import { database } from '#lib/server/db/schema.js';
import { cancelJob, observeJob, resetJobs } from '#lib/server/platform/jobs.js';
import { stopScheduler } from '#lib/server/platform/scheduler.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import { forgetSetParts, getSetStatus, recordSet } from './backup-sets.js';
import type { BackupGap } from '#lib/backups.js';
import { clearRuns, lastRun, listRuns, partsOf } from '#lib/server/backup/backup-runs.js';
import { connectRepo } from '#lib/server/backup/backup-connect.js';
import { forgetSnapshots } from '#lib/server/backup/backup-snapshots.js';
import { SET_TAG_PREFIX } from '#lib/backups.js';
import { adoptServer, otherServers, ownerTag } from '#lib/server/backup/backup-owner.js';
import { keepWholeBackups } from '#lib/server/backup/retention-run.js';
import { getPlan, setPlan } from '#lib/server/backup/backup-selection.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { listRepos } from './backup-repos.js';
import type { Db } from '#lib/server/db/index.js';
import { testDb } from '#lib/server/db/db-testing.js';

describe('what retention keeps', () => {
	let db: Db;
	beforeEach(() => {
		db = testDb();
		resetJobs();
		resetTurns();
		stopScheduler();
	});
	afterEach(() => stopScheduler());

	it('marks every snapshot of a backup with the identity of the server', async () => {
		const calls: { op: string; params: unknown }[] = [];
		const agent = fakeAgent(calls, new Set(), false);
		await connectRepo(repo, '', { db, agent });
		setPlan({ ...getPlan(db), includeDocker: false }, db);
		addDatabase(db);
		await done(runBackup('manual', { db, agent }));
		const all = made.get(calls) ?? [];
		expect(all).toHaveLength(3);
		expect(all.every((s) => s.tags.includes(ownerTag(db)))).toBe(true);
		// one mark for all parts of the backup, the list of them too (the backup server goes by it)
		const marks = new Set(all.map((s) => s.tags.find((t) => t.startsWith(SET_TAG_PREFIX))));
		expect([...marks]).toEqual([expect.stringMatching(/^set:[0-9a-f]+-\d+$/)]);
	});

	// regression: a disk or folder that was left out did not show in the outcome of the backup
	it('ends with a warning while something of what it saves is left out', async () => {
		const agent = fakeAgent([], new Set(), false);
		await connectRepo(repo, '', { db, agent });
		setPlan({ ...getPlan(db), includeData: false, includeDocker: false }, db);
		const gap = {
			id: 'disk:/srv/apps/x/up',
			kind: 'disk' as const,
			name: '/srv/apps/x/up',
			paths: ['/srv/apps/x/up'],
			owners: [],
			accepted: false
		};
		const last = async (gaps: BackupGap[]) => {
			await done(runBackup('manual', { db, agent, gaps: () => Promise.resolve(gaps) }));
			return lastRun('backup', db)!;
		};
		const warned = await last([
			gap,
			{ ...gap, id: 'folder:/home/a', kind: 'folder', name: '/home/a' }
		]);
		expect(warned.status).toBe('warning');
		expect(warned.log).toContain('not in the backup: /srv/apps/x/up');
		expect(warned.log).not.toContain('/home/a');
		expect((await last([{ ...gap, accepted: true }])).status).toBe('ok');
	});

	// regression: retention put the parts together from the run history; once it was cleared, each kind
	// of part was kept by its own tags, and a backup's database outlived its files
	it('keeps or lets go of whole backups after the run history is cleared', async () => {
		const calls: { op: string; params: unknown }[] = [];
		const agent = fakeAgent(calls, new Set(), false);
		await connectRepo(repo, '', { db, agent });
		const none = { keepHourly: 0, keepDaily: 0, keepWeekly: 0, keepMonthly: 0, keepYearly: 0 };
		setPlan(
			{
				...getPlan(db),
				includeData: false,
				includeDocker: false,
				policy: { keepLast: 2, ...none }
			},
			db
		);
		addDatabase(db);
		await done(runBackup('manual', { db, agent }));
		const first = (made.get(calls) ?? []).map((s) => s.id);
		expect(first).toHaveLength(3);
		const files = first.find((id) => id.slice(16).startsWith(snapOf(['files', 'listed'])))!;
		db.delete(database).run();
		await done(runBackup('manual', { db, agent }));
		clearRuns(db);
		// the parts are still known without the history
		expect(partsOf(listRepos(db)[0].id, files, db)?.size).toBe(1);
		await done(runBackup('manual', { db, agent }));
		const forgotten = calls
			.filter((c) => c.op === 'restic.forget-snapshots')
			.flatMap((c) => (c.params as { snapshots: string[] }).snapshots);
		// all of the first backup, its file snapshot last; nothing of the two kept
		expect(forgotten).toHaveLength(3);
		expect(new Set(forgotten)).toEqual(new Set(first));
		expect(forgotten.at(-1)).toBe(files);
		expect(partsOf(listRepos(db)[0].id, files, db)).toBeNull();
	});

	// regression: a run cut short was weighed again and could keep the rest of a backup it had begun to
	// let go of; parts let go by hand or elsewhere stayed written down as parts
	it('finishes what a cut run began, and keeps the parts written down in step with the repository', async () => {
		const calls: { op: string; params: unknown }[] = [];
		const agent = fakeAgent(calls, new Set(), false);
		await connectRepo(repo, '', { db, agent });
		const none = { keepHourly: 0, keepDaily: 0, keepWeekly: 0, keepMonthly: 0, keepYearly: 0 };
		setPlan(
			{
				...getPlan(db),
				includeData: false,
				includeDocker: false,
				policy: { keepLast: 9, ...none }
			},
			db
		);
		addDatabase(db);
		await done(runBackup('manual', { db, agent }));
		const first = (made.get(calls) ?? []).map((s) => s.id);
		const files = first.find((id) => id.slice(16).startsWith(snapOf(['files', 'listed'])))!;
		const dump = first.find(
			(id) => id !== files && !id.slice(16).startsWith(snapOf(['manifest']))
		)!;
		const repoId = listRepos(db)[0].id;
		// a run cut short had let go of the database part of the first backup and was to let go of
		// the rest; weighed again (keep 9) the policy would keep it all
		setSetting('retention_pending', { [repoId]: first.filter((id) => id !== dump) }, db);
		made.set(
			calls,
			(made.get(calls) ?? []).filter((x) => x.id !== dump)
		);
		forgetSetParts(repoId, [dump], db);
		await done(runBackup('manual', { db, agent }));
		const forgotten = () =>
			calls
				.filter((c) => c.op === 'restic.forget-snapshots')
				.flatMap((c) => (c.params as { snapshots: string[] }).snapshots);
		expect(new Set(forgotten())).toEqual(new Set(first.filter((id) => id !== dump)));
		expect(getSetting('retention_pending', db)?.[repoId]).toBeUndefined();
		expect(partsOf(listRepos(db)[0].id, files, db)).toBeNull();
		// a part let go elsewhere: the backup it belonged to is whole no more
		const second = (made.get(calls) ?? []).map((x) => x.id);
		const files2 = second.find((id) => id.slice(16).startsWith(snapOf(['files', 'listed'])))!;
		const dump2 = [...(partsOf(listRepos(db)[0].id, files2, db) ?? [])][0];
		made.set(
			calls,
			(made.get(calls) ?? []).filter((x) => x.id !== dump2)
		);
		await done(runBackup('manual', { db, agent }));
		expect(getSetStatus(repoId, files2, db)).toBe('partial');
		expect(partsOf(listRepos(db)[0].id, files2, db)?.size).toBe(0);
		// let go by hand: no part of anything, and what is left of its backup is not whole
		const third = (made.get(calls) ?? []).find(
			(x) => x.id.slice(16).startsWith(snapOf(['files', 'listed'])) && x.id !== files2
		)!.id;
		const part3 = [...(partsOf(listRepos(db)[0].id, third, db) ?? [])][0];
		await done(forgetSnapshots(listRepos(db)[0], [part3], { db, agent }));
		expect(partsOf(listRepos(db)[0].id, third, db)?.size).toBe(0);
		expect(getSetStatus(repoId, third, db)).toBe('partial');
	});

	// regression: retention guessed the parts of a backup whose list is lost by their time
	it('keeps a backup whose list of parts is lost, whole, and says so', async () => {
		const calls: { op: string; params: unknown }[] = [];
		const at = (h: number) => new Date(Date.UTC(2026, 11, 20, h)).toISOString();
		const s = (id: string, h: number, tags: string[]): ResticSnapshot => ({
			id: id.padEnd(64, '0'),
			shortId: id.slice(0, 8),
			time: at(h),
			hostname: hostname(),
			paths: ['/srv'],
			tags: [...tags, ownerTag(db)],
			summary: null
		});
		const list = [
			s('1111', 1, ['files', 'listed']),
			s('2222', 2, ['db', 'db:x']),
			s('3333', 5, ['files', 'listed']),
			{
				...s('4444', 6, ['manifest']),
				paths: [`/atc-backup-manifest-${'3333'.padEnd(16, '0')}.json`]
			}
		];
		const files = new Map<string, string>();
		const agent: AgentLike = {
			call: async (op, params, o) => {
				await Promise.resolve();
				calls.push({ op, params });
				if (op === 'restic.snapshot-list') {
					o?.onEvent?.('progress', { snapshots: list });
					return { count: list.length } as never;
				}
				// the list of the newer backup, as restic dumps it into a file the agent then reads
				if (op === 'restic.dump') {
					files.set(
						(params as { outFile: string }).outFile,
						JSON.stringify({ atc: 'backup', v: 1, files: '3333'.padEnd(16, '0'), parts: [] })
					);
					return {} as never;
				}
				if (op === 'fs.read')
					return { content: files.get((params as { path: string }).path) ?? '' } as never;
				return { ok: true, removed: 0 } as never;
			}
		};
		await connectRepo(repo, '', { db, agent });
		const lines: string[] = [];
		const none = { keepHourly: 0, keepDaily: 0, keepWeekly: 0, keepMonthly: 0, keepYearly: 0 };
		const r = await keepWholeBackups(listRepos(db)[0], { keepLast: 1, ...none }, false, {
			db,
			a: agent,
			signal: new AbortController().signal,
			emit: (l) => void lines.push(l)
		});
		expect(r.removed).toBe(0);
		expect(lines.join('\n')).toContain('backup 1111 kept');
	});

	describe('retention of a repository by itself', () => {
		const at = (h: number) => new Date(Date.UTC(2026, 11, 20, h)).toISOString();
		const s = (id: string, h: number, tags: string[], host = hostname()): ResticSnapshot => ({
			id: id.padEnd(64, '0'),
			shortId: id.slice(0, 8),
			time: at(h),
			hostname: host,
			paths: ['/srv'],
			// what is taken under another name is from before there were identities
			tags: host === hostname() ? [...tags, ownerTag(db)] : tags,
			summary: null
		});
		const none = { keepHourly: 0, keepDaily: 0, keepWeekly: 0, keepMonthly: 0, keepYearly: 0 };
		/**
		 * A repository holding `list`; `there`: what is found when asked for by id.
		 * A repository holding `list`; `lose`: a page of the list lost on the way.
		 */
		const world = (list: ResticSnapshot[], lose = false) => {
			const calls: { op: string; params: Record<string, unknown> }[] = [];
			const agent: AgentLike = {
				call: async (op, params, o) => {
					await Promise.resolve();
					const p = params as Record<string, unknown>;
					calls.push({ op, params: p });
					order.push(op);
					if (op === 'restic.snapshot-list') {
						for (let i = lose ? 500 : 0; i < list.length; i += 500)
							o?.onEvent?.('progress', { snapshots: list.slice(i, i + 500) });
						return { count: list.length } as never;
					}
					return { ok: true, removed: 0 } as never;
				}
			};
			return { calls, agent };
		};
		const run = async (agent: AgentLike, prune = false) => {
			if (listRepos(db).length === 0) await connectRepo(repo, '', { db, agent });
			const lines: string[] = [];
			const r = await keepWholeBackups(listRepos(db)[0], { keepLast: 1, ...none }, prune, {
				db,
				a: agent,
				signal: new AbortController().signal,
				emit: (l) => void lines.push(l)
			});
			return { r, lines };
		};
		/** Each is a whole backup of files alone, written down as the panel does. */
		const whole = async (agent: AgentLike, list: ResticSnapshot[]) => {
			if (listRepos(db).length === 0) await connectRepo(repo, '', { db, agent });
			for (const x of list) recordSet(listRepos(db)[0].id, x.id, [], 'ok', db);
		};
		const forgets = (calls: { op: string; params: Record<string, unknown> }[]) =>
			calls.filter((c) => c.op === 'restic.forget-snapshots').map((c) => c.params);

		// regression: from the day the server got a new name its older backups counted as
		// another server's, and were never thinned again
		it("thins the backups taken under a name the server had before, and no other server's", async () => {
			const list = [
				s('aaaa', 1, ['files'], 'old-name'),
				s('bbbb', 3, ['files'], 'old-name'),
				s('cccc', 5, ['files']),
				s('dddd', 2, ['files'], 'someone-else'),
				s('eeee', 4, ['files'], 'someone-else')
			];
			const before = world(list);
			await whole(before.agent, list);
			await run(before.agent);
			// the name is not known yet: only today's count, and there is one of them
			expect(forgets(before.calls)).toEqual([]);
			expect(otherServers(list, db)).toEqual([
				{ host: 'old-name', server: null, count: 2 },
				{ host: 'someone-else', server: null, count: 2 }
			]);

			rememberHostname('old-name', db);
			rememberHostname('old-name', db);
			rememberHostname(hostname(), db);
			expect([...ownHostnames(db)]).toEqual([hostname(), 'old-name']);
			// known as a name of this server is not enough: another one may have had it too
			const named = world(list);
			await run(named.agent);
			expect(forgets(named.calls)).toEqual([]);
			adoptServer('old-name', null, db);
			const after = world(list);
			await run(after.agent);
			expect(forgets(after.calls)).toMatchObject([
				{ snapshots: ['aaaa'.padEnd(64, '0'), 'bbbb'.padEnd(64, '0')] }
			]);
			expect(otherServers(list, db)).toEqual([{ host: 'someone-else', server: null, count: 2 }]);
		});

		// regression: each kind was thinned by itself, and what stayed was the files of one backup
		// beside the databases of another
		it('keeps the backups no list tells the parts of until all of them may go, then takes all', async () => {
			const old = [
				s('aaaa', 1, ['files']),
				s('abab', 2, ['db', 'db:x']),
				s('acac', 3, ['files']),
				s('adad', 4, ['db', 'db:x'])
			];
			const own = s('mine', 4, ['by-hand']);
			const now = s('bbbb', 5, ['files']);
			const alone = world([...old, own]);
			const { lines } = await run(alone.agent);
			expect(forgets(alone.calls)).toEqual([]);
			expect(lines.join('\n')).toContain(
				'4 snapshots of backups without a list of their parts are kept'
			);
			// (a policy of the last one alone reaches back no day)
			const after = world([...old, own, now]);
			await whole(after.agent, [now]);
			await run(after.agent);
			expect(forgets(after.calls)).toMatchObject([
				{ snapshots: ['abab', 'adad', 'aaaa', 'acac'].map((id) => id.padEnd(64, '0')) }
			]);
		});

		// regression: what it began to let go of was written, but not waited for on the disk
		it('puts what it begins to let go of on the disk before the first goes', async () => {
			const list = [s('aaaa', 1, ['files']), s('bbbb', 5, ['files'])];
			const { calls, agent } = world(list);
			await whole(agent, list);
			order.length = 0;
			await run(agent);
			expect(forgets(calls)).toMatchObject([{ snapshots: ['aaaa'.padEnd(64, '0')] }]);
			const first = order.indexOf('restic.forget-snapshots');
			expect(order.slice(0, first)).toContain('disk');
		});

		// regression: retention listed the last 1000 of each path: a snapshot begun on past them was taken
		// for gone, and the parts of a backup whose file snapshot was past them for loose ones
		it('weighs every snapshot of the repository, sent in pages', async () => {
			const others = Array.from({ length: 1200 }, (_, i) =>
				s(`f${String(i).padStart(7, '0')}`, 2, ['files'], 'another-server')
			);
			const begun = s('cccc', 1, ['db', 'db:x']);
			const { calls, agent } = world([...others, begun]);
			await connectRepo(repo, '', { db, agent });
			setSetting(
				'retention_pending',
				{ [listRepos(db)[0].id]: [begun.id, 'dddd'.padEnd(64, '0')] },
				db
			);
			await run(agent);
			// one already gone is not asked for: restic would let go of none of the list
			expect(forgets(calls)[0]).toMatchObject({ snapshots: [begun.id] });
		});
		it('lets go of nothing when a page of the list did not come', async () => {
			const list = Array.from({ length: 600 }, (_, i) =>
				s(`f${String(i).padStart(7, '0')}`, i % 24, ['files'])
			);
			const { calls, agent } = world(list, true);
			await expect(run(agent)).rejects.toThrow('incomplete');
			expect(forgets(calls)).toEqual([]);
		});

		// regression: the data of a cut run's snapshots stayed with nothing new to let go of; and the
		// record that a prune was owed went before the prune ran
		it('drops the data of what an earlier run let go of, until a prune ran', async () => {
			const list = [s('aaaa', 1, ['files']), s('bbbb', 5, ['files'])];
			const { calls, agent } = world(list);
			await whole(agent, list);
			const id = listRepos(db)[0].id;
			// a run without prune lets go of one: the prune is owed
			await run(agent);
			expect(getSetting('retention_prune_due', db)?.[id]).toBe(true);
			// the prune fails: still owed
			const failing: AgentLike = {
				call: (op, params, o) =>
					op === 'restic.forget-snapshots'
						? Promise.reject(new Error('repository away'))
						: agent.call(op as never, params as never, o)
			};
			const one = world([s('bbbb', 5, ['files'])]);
			await expect(
				run(
					{
						call: (op, p, o) =>
							op === 'restic.snapshot-list'
								? one.agent.call(op as never, p as never, o as never)
								: failing.call(op as never, p as never, o as never)
					},
					true
				)
			).rejects.toThrow('away');
			expect(getSetting('retention_prune_due', db)?.[id]).toBe(true);
			// nothing new to let go of: the prune alone runs, then nothing is owed
			const { r } = await run(one.agent, true);
			expect(forgets(one.calls)).toMatchObject([{ snapshots: [], prune: true }]);
			expect(r.pruned).toBe(true);
			expect(getSetting('retention_prune_due', db)?.[id]).toBeUndefined();
			expect(calls.length).toBeGreaterThan(0);
		});

		// regression: the parts of a backup whose list is lost were found by time only; one a clock had
		// moved went with its tag group
		it('lets go of no snapshot no backup names while a list is lost', async () => {
			const { calls, agent } = world([
				s('1111', 1, ['files', 'listed']),
				s('5555', 10, ['db', 'db:x']),
				s('6666', 12, ['db', 'db:x']),
				s('7777', 14, ['files'])
			]);
			const { lines } = await run(agent);
			expect(forgets(calls)).toEqual([]);
			expect(lines.join('\n')).toContain('no backup names kept');
		});
	});

	// regression: when the list of parts could not be written the backup still counted as whole, and
	// retention ran
	it('tries the list of parts twice; without it the backup is incomplete and retention waits', async () => {
		const calls: { op: string; params: unknown }[] = [];
		const agent = fakeAgent(calls, new Set(), false);
		await connectRepo(repo, '', { db, agent });
		addDatabase(db);
		setPlan({ ...getPlan(db), includeData: false, includeDocker: false }, db);
		const flaky: AgentLike = {
			call: async (op: string, params: unknown, o?: unknown) => {
				if (op === 'restic.backup' && (params as { tags: string[] }).tags.includes('manifest')) {
					calls.push({ op: 'manifest', params });
					throw new Error('repository away');
				}
				return agent.call(op as never, params as never, o as never);
			}
		};
		const job = await done(runBackup('manual', { db, agent: flaky }));
		expect(calls.filter((c) => c.op === 'manifest')).toHaveLength(2);
		expect(calls.map((c) => c.op)).not.toContain('restic.forget-snapshots');
		expect(job.status).not.toBe('ok');
		expect(listRuns(10, db).find((r) => r.kind === 'backup')?.log).toMatch(
			/failed .* list of parts/
		);
	});

	// regression: a list of parts restic answered for without a snapshot counted as written
	it('counts a list of parts written only when restic made its snapshot', async () => {
		const calls: { op: string; params: unknown }[] = [];
		const agent = fakeAgent(calls, new Set(), false);
		await connectRepo(repo, '', { db, agent });
		setPlan({ ...getPlan(db), includeData: false, includeDocker: false }, db);
		const empty = {
			call: async (op: string, params: unknown, o?: unknown) => {
				const r = await agent.call(op as never, params as never, o as never);
				return op === 'restic.backup' && (params as { tags: string[] }).tags.includes('manifest')
					? ({ ...(r as object), snapshotId: null } as never)
					: r;
			}
		} as AgentLike;
		const job = await done(runBackup('manual', { db, agent: empty }));
		expect(job.status).not.toBe('ok');
		expect(calls.map((c) => c.op)).not.toContain('restic.forget-snapshots');
		expect(listRuns(10, db).find((r) => r.kind === 'backup')?.status).toBe('partial');
	});

	// regression: the parts were written down when the backup ended. One that was stopped
	// after its files were saved looked like a backup whose list was lost: kept for ever, with
	// every snapshot no backup names
	it('writes down the parts of a backup that is stopped, and lets them go after the next one', async () => {
		const calls: { op: string; params: unknown }[] = [];
		const inner = fakeAgent(calls);
		let hang = true;
		const agent: AgentLike = {
			call: (op, params, options) =>
				hang && op === 'restic.backup' && (params as { tags: string[] }).tags.includes('db')
					? new Promise((_, reject) =>
							options?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
						)
					: inner.call(op, params, options)
		};
		await connectRepo(repo, '', { db, agent });
		const [r] = listRepos(db);
		addDatabase(db);
		setPlan({ ...getPlan(db), includeData: false, includeDocker: false }, db);
		const job = runBackup('manual', { db, agent });
		await expect.poll(() => (made.get(calls) ?? []).length).toBe(1);
		await new Promise((wait) => setTimeout(wait, 30));
		expect(cancelJob(job.id)).toBe(true);
		expect((await done(job)).status).toBe('failed');
		const cut = made.get(calls)!.find((x) => x.tags.includes('files'))!;
		expect(getSetStatus(r.id, cut.id, db)).toBe('failed');
		// a first pass of a backup that stops apps, left by one that did not end
		made
			.get(calls)!
			.push({ ...cut, id: 'f'.repeat(64), shortId: 'ffffffff', tags: ['warm', ownerTag(db)] });

		hang = false;
		const lines: string[] = [];
		const next = runBackup('manual', { db, agent });
		observeJob(next.id, (e) => e.type === 'line' && lines.push(e.line));
		expect((await done(next)).status).not.toBe('failed');
		const left = made.get(calls)!.map((x) => x.id);
		expect(left).not.toContain(cut.id);
		expect(left).not.toContain('f'.repeat(64));
		expect(left).toHaveLength(3);
		expect(lines.join('\n')).not.toContain('the list of its parts is missing');
	});
});
