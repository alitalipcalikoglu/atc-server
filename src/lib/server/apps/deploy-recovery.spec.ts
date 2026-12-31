import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { type Db } from '#lib/server/db/index.js';
import { deploy, notificationEvent } from '#lib/server/db/schema.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { createApp, getApp, setCurrentRelease, type AppRow } from '#lib/server/apps/apps.js';
import { appInput } from '#lib/server/apps/app-input.js';
import { HeavyQueueFullError } from '#lib/server/platform/heavy-jobs.js';
import { JobConflictError, resetJobs, startAnyJob as startJob } from '#lib/server/platform/jobs.js';
import { routeApp } from './standby.js';
import {
	deployEnded,
	deployLeftUnfinished,
	noteCutDeploys,
	recoveryOf,
	recoveryView,
	recoveryWaitMs,
	tendRecoveries
} from './deploy-recovery.js';
import { testDb } from '#lib/server/db/db-testing.js';

const held: { db: unknown } = vi.hoisted(() => ({ db: null }));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<object>()),
	getDb: () => held.db
}));

let db: Db;
let row: AppRow;
let now: Date;
const deps = (agent: AgentLike, start: unknown = vi.fn()) => ({
	db,
	agent,
	start: start as never,
	now: () => now
});
const agentWith = (answer: () => Promise<unknown>) => {
	const calls: { op: string; params: unknown }[] = [];
	const agent: AgentLike = {
		call: ((op: string, params: unknown) => {
			calls.push({ op, params });
			return op === 'fs.stat' ? answer() : Promise.resolve({ ok: true });
		}) as never
	};
	return { agent, calls };
};
const up = () => Promise.resolve({});
const down = () => Promise.reject(new AgentError('unavailable', 'agent down'));
type Kind = (typeof deploy.$inferInsert)['kind'];
const cut = (releaseDir: string, switched: boolean, wasRunning = true, kind: Kind = 'git') =>
	db
		.insert(deploy)
		.values({
			targetKind: 'app',
			targetId: row.id,
			kind,
			status: 'running',
			actor: 'admin',
			startedAt: now.toISOString(),
			releaseDir,
			switchedAt: switched ? now.toISOString() : null,
			wasRunning
		})
		.run();
const closeDeploys = () => db.update(deploy).set({ status: 'failed' }).run();
const events = () =>
	db.select().from(notificationEvent).where(eq(notificationEvent.kind, 'deploy.recovery')).all();
const job = (work: () => Promise<unknown>) =>
	vi.fn(() => startJob(`x:${Math.random()}`, work, { exclusive: false }));

describe('deploys cut by a stop of the panel', () => {
	let old: string, fresh: string;
	beforeEach(() => {
		db = testDb();
		held.db = db;
		resetJobs();
		now = new Date('2026-12-20T10:00:00Z');
		row = createApp(appInput.parse({ name: 'Shop', source: { kind: 'archive' } }), db);
		old = `${row.dir}/releases/old`;
		fresh = `${row.dir}/releases/new`;
		setCurrentRelease(row.id, old, db);
		row = getApp(row.id, db)!;
	});

	it('waits for an agent that comes late instead of giving up', async () => {
		// regression: it looked ten times in twenty seconds and then left the app as it was
		cut(fresh, true);
		noteCutDeploys(db, now);
		closeDeploys();
		const start = job(() => Promise.resolve());
		for (let i = 0; i < 40; i++) {
			await tendRecoveries(deps(agentWith(down).agent, start));
			now = new Date(now.getTime() + 300_000);
		}
		expect(start).not.toHaveBeenCalled();
		expect(recoveryOf(row.id, db)).toMatchObject({ state: 'waiting', attempts: 40 });
		await tendRecoveries(deps(agentWith(up).agent, start));
		expect(start).toHaveBeenCalledWith(
			'app',
			row.id,
			expect.objectContaining({ kind: 'rollback', releaseDir: old, leaveStopped: false })
		);
		expect(recoveryOf(row.id, db)).toBeUndefined();
		expect(events()).toHaveLength(1);
		expect(recoveryWaitMs(0)).toBe(3000);
		expect(recoveryWaitMs(99)).toBe(300_000);
	});

	// regression: the notes were made at panel start only; an agent that restarted in the
	// middle of a deploy left the link at the new release and the record at the old one
	it('notes a deploy that could not go back for want of the agent, and goes back when it answers', async () => {
		const outcome = {
			id: 1,
			status: 'failed' as const,
			releaseDir: null,
			commit: null,
			error: 'agent connection closed',
			unfinished: { releaseDir: fresh, previous: old, wasRunning: true }
		};
		const start = job(() => Promise.resolve());
		expect(deployLeftUnfinished(row.id, outcome, deps(agentWith(down).agent, start))).toBe(true);
		// it is looked at right away; the agent is still away
		await vi.waitFor(() => expect(recoveryOf(row.id, db)?.attempts).toBe(1));
		expect(start).not.toHaveBeenCalled();
		expect(recoveryOf(row.id, db)).toMatchObject({ switched: true, previous: old });
		// noted once: the same deploy reported again changes nothing
		expect(deployLeftUnfinished(row.id, outcome, deps(agentWith(down).agent, start))).toBe(false);
		now = new Date(now.getTime() + 600_000);
		await tendRecoveries(deps(agentWith(up).agent, start));
		expect(start).toHaveBeenCalledWith(
			'app',
			row.id,
			expect.objectContaining({ kind: 'rollback', releaseDir: old, recovery: true })
		);
		expect(recoveryOf(row.id, db)).toBeUndefined();
		// a deploy that ended without such a note leaves none
		expect(
			deployLeftUnfinished(row.id, { ...outcome, unfinished: undefined }, deps(agentWith(up).agent))
		).toBe(false);
	});

	it('removes only the half-made release when the live one was never touched', async () => {
		cut(fresh, false);
		noteCutDeploys(db, now);
		const { agent, calls } = agentWith(up);
		const start = vi.fn();
		await tendRecoveries(deps(agent, start));
		expect(start).not.toHaveBeenCalled();
		// what was tried beside the live release (standby.ts) goes before the folder it runs from
		expect(calls.map((c) => c.op).filter((op) => op !== 'fs.stat')).toEqual([
			'pm2.action',
			'fs.delete'
		]);
		expect(calls.find((c) => c.op === 'pm2.action')?.params).toEqual({
			name: `app-${row.id}:atc-standby`,
			action: 'delete'
		});
		expect(calls.find((c) => c.op === 'fs.delete')?.params).toEqual({
			paths: [fresh],
			recursive: true,
			below: row.dir
		});
		expect(recoveryOf(row.id, db)).toBeUndefined();
	});

	// regression: a going back cut by a stop of the panel works in a release that ran before;
	// it was taken for the half-made folder of a deploy and removed, the moment it was wanted back
	it.each(['rollback', 'restore', 'resume'] as const)(
		'keeps the release a cut %s was working in',
		async (kind) => {
			const good = `${row.dir}/releases/good`;
			db.insert(deploy)
				.values({
					targetKind: 'app',
					targetId: row.id,
					kind: 'git',
					status: 'ok',
					actor: 'admin',
					startedAt: '2026-12-19T10:00:00.000Z',
					releaseDir: good
				})
				.run();
			for (const switched of [false, true]) {
				cut(good, switched, true, kind);
				noteCutDeploys(db, now);
				closeDeploys();
				const { agent, calls } = agentWith(up);
				await tendRecoveries(
					deps(
						agent,
						job(() => Promise.resolve())
					)
				);
				expect(recoveryOf(row.id, db)).toBeUndefined();
				expect(calls.filter((c) => c.op === 'fs.delete')).toEqual([]);
			}
		}
	);

	it('keeps a folder it knows no deploy for, and one another deploy made good', async () => {
		// the history of the folder is gone (pruned): nothing says it is half made
		cut(fresh, false, true, 'rollback');
		noteCutDeploys(db, now);
		db.delete(deploy).run();
		const { agent, calls } = agentWith(up);
		await tendRecoveries(deps(agent));
		expect(calls.filter((c) => c.op === 'fs.delete')).toEqual([]);
	});

	it('leaves an app that was stopped before the deploy stopped', async () => {
		cut(fresh, true, false);
		noteCutDeploys(db, now);
		const start = job(() => Promise.resolve());
		await tendRecoveries(deps(agentWith(up).agent, start));
		expect(start).toHaveBeenCalledWith(
			'app',
			row.id,
			expect.objectContaining({ leaveStopped: true })
		);
	});

	it('finishes a first deploy, which has nothing to go back to', async () => {
		setCurrentRelease(row.id, null, db);
		cut(fresh, true);
		noteCutDeploys(db, now);
		const start = job(() => Promise.resolve());
		const { agent, calls } = agentWith(up);
		await tendRecoveries(deps(agent, start));
		expect(start).toHaveBeenCalledWith(
			'app',
			row.id,
			expect.objectContaining({ kind: 'resume', releaseDir: fresh })
		);
		expect(calls.some((c) => c.op === 'fs.delete')).toBe(false);
	});

	// regression: a full line of heavy work at the start of the panel counted as an
	// app that could not be put right, and nobody tried again
	it('tries again when there was no place for the work', async () => {
		for (const refused of [new HeavyQueueFullError(), new JobConflictError('deploy:shop', 'j1')]) {
			cut(fresh, true);
			noteCutDeploys(db, now);
			const start = vi.fn(() => {
				throw refused;
			});
			await tendRecoveries(deps(agentWith(up).agent, start));
			expect(start).toHaveBeenCalledTimes(1);
			expect(recoveryView(row.id, db)).toMatchObject({ state: 'waiting' });
		}
		expect(events()).toEqual([]);
	});

	it('says so when the app does not come back, until a deploy succeeds', async () => {
		// regression: it counted as recovered as soon as the rollback was started
		cut(fresh, true);
		noteCutDeploys(db, now);
		const start = job(() => Promise.reject(new Error('health check failed')));
		await tendRecoveries(deps(agentWith(up).agent, start));
		expect(recoveryView(row.id, db)).toMatchObject({
			state: 'failed',
			error: expect.stringContaining('health check failed') as string
		});
		expect(events()).toMatchObject([{ severity: 'critical', state: 'firing' }]);
		// not tried over and over: the user decides
		await tendRecoveries(deps(agentWith(up).agent, start));
		expect(start).toHaveBeenCalledTimes(1);
		const outcome = { id: 1, releaseDir: fresh, commit: null, error: null };
		deployEnded(row.id, { ...outcome, status: 'failed' }, db);
		expect(recoveryView(row.id, db)).not.toBeNull();
		deployEnded(row.id, { ...outcome, status: 'ok' }, db);
		expect(recoveryView(row.id, db)).toBeNull();
		expect(events()).toMatchObject([{ state: 'resolved' }]);
	});

	it('keeps what it noted first when the panel stops again in the middle', () => {
		cut(fresh, true, false);
		noteCutDeploys(db, now);
		closeDeploys();
		// the rollback the recovery started was cut too
		cut(old, true, true);
		noteCutDeploys(db, now);
		expect(recoveryOf(row.id, db)).toMatchObject({
			releaseDir: fresh,
			previous: old,
			wasRunning: false,
			state: 'waiting'
		});
	});

	it('takes the stand-in of the cut deploy away, not one the visitors were left with', async () => {
		const removed = async () => {
			cut(`${row.dir}/releases/new`, false);
			noteCutDeploys(db, now);
			db.update(deploy).set({ status: 'failed' }).run();
			const a = agentWith(up);
			await tendRecoveries(deps(a.agent));
			return a.calls.filter((c) => JSON.stringify(c.params).includes(':atc-standby')).length > 0;
		};
		expect(await removed()).toBe(true);
		await routeApp(row.id, 3999, () => Promise.resolve());
		expect(await removed()).toBe(false);
		await routeApp(row.id, null, () => Promise.resolve());
	});
});
