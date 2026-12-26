// Deploys cut short by a stop of the panel. What has to be put right is a row in the database
// (`deploy_recovery`) from the moment the panel starts until it is done: an agent that comes late is
// waited for, another stop of the panel changes nothing, and it counts as done only when the release
// answers again.
import { errMessage } from '#lib/shared/error-message.js';
import { and, eq, inArray } from 'drizzle-orm';
import { agent as realAgent, type AgentLike } from '#lib/server/agent/client.js';
import { deleteProcess, getApp, type AppRow } from '#lib/server/apps/apps.js';
import { inAppTurn } from '#lib/server/apps/app-turn.js';
import { standbyName, standbyPort } from '#lib/server/apps/standby.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { deploy, deployRecovery } from '#lib/server/db/schema.js';
import { neverGood } from '#lib/server/apps/deploy-release.js';
import type { DeployOutcome } from '#lib/server/apps/deploy-context.js';
import { deployRunning, startDeploy } from '#lib/server/apps/deploy-jobs.js';
import { isBusy } from '#lib/server/platform/busy.js';
import { follow, JobConflictError } from '#lib/server/platform/jobs.js';
import { log } from '#lib/server/log.js';
import { fire, notify, resolve } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import { AgentError } from '#lib/shared/agent/protocol.js';

export type RecoveryRow = typeof deployRecovery.$inferSelect;

/** Seconds until the next look while the agent does not answer; the last one repeats. */
const WAITS = [3, 3, 5, 10, 30, 60, 120, 300];
export const recoveryWaitMs = (attempts: number): number =>
	WAITS[Math.min(attempts, WAITS.length - 1)] * 1000;

/**
 * Boot, before the running deploys are closed as failed: notes every app deploy that was cut short.
 * One already being put right stays as it was noted first: its own start is what was cut this time.
 */
export function noteCutDeploys(db: Db = getDb(), now = new Date()): number {
	const at = now.toISOString();
	db.update(deployRecovery)
		.set({ state: 'waiting', attempts: 0, nextAt: at })
		.where(inArray(deployRecovery.state, ['waiting', 'running']))
		.run();
	const cut = db
		.select()
		.from(deploy)
		.where(and(eq(deploy.status, 'running'), eq(deploy.targetKind, 'app')))
		.all();
	for (const d of cut) {
		const row = getApp(d.targetId, db);
		if (!row || !d.releaseDir) continue;
		const known = recoveryOf(row.id, db);
		if (known && known.state !== 'failed') continue;
		if (known) dropRecovery(row.id, db);
		db.insert(deployRecovery)
			.values({
				appId: row.id,
				releaseDir: d.releaseDir,
				previous: row.currentRelease,
				switched: d.switchedAt !== null,
				wasRunning: d.wasRunning ?? true,
				state: 'waiting',
				nextAt: at,
				createdAt: at
			})
			.run();
	}
	return cut.length;
}

export const recoveryOf = (appId: string, db: Db = getDb()): RecoveryRow | undefined =>
	db.select().from(deployRecovery).where(eq(deployRecovery.appId, appId)).get();

export function dropRecovery(appId: string, db: Db = getDb()): void {
	db.delete(deployRecovery).where(eq(deployRecovery.appId, appId)).run();
}

type Deps = {
	db?: Db;
	agent?: AgentLike;
	start?: typeof startDeploy;
	now?: () => Date;
};

/** Whether the agent answers at all: what failed while it did not is tried again. */
const reachable = (a: AgentLike, dir: string): Promise<boolean> =>
	a.call('fs.stat', { path: dir }).then(
		() => true,
		(e: unknown) => e instanceof AgentError && e.code === 'not_found'
	);

/** Whether the folder is what a deploy that never succeeded fetched, and nothing else (`neverGood`). */
function fetchedAndNeverGood(appId: string, releaseDir: string, db: Db): boolean {
	return neverGood(
		db
			.select({ kind: deploy.kind, status: deploy.status })
			.from(deploy)
			.where(
				and(
					eq(deploy.targetKind, 'app'),
					eq(deploy.targetId, appId),
					eq(deploy.releaseDir, releaseDir)
				)
			)
			.all()
	);
}

/** The half-made release is removed only when neither the app nor the link uses it. */
async function removeHalfMade(
	a: AgentLike,
	row: AppRow,
	releaseDir: string,
	db: Db
): Promise<void> {
	if (!releaseDir.startsWith(`${row.dir}/releases/`)) return;
	if (!fetchedAndNeverGood(row.id, releaseDir, db)) return;
	await a
		.call('fs.delete', { paths: [releaseDir], recursive: true }, { timeoutMs: 300_000 })
		.catch((err: unknown) =>
			log.warn({ err, dir: releaseDir }, 'deploy: half-made release not removed')
		);
}

/** One try at putting an app right. Returns false when it has to be tried again later. */
async function recoverOne(r: RecoveryRow, deps: Required<Deps>): Promise<boolean> {
	const { db, agent: a } = deps;
	const row = getApp(r.appId, db);
	if (!row) {
		dropRecovery(r.appId, db);
		return true;
	}
	const set = (patch: Partial<RecoveryRow>): void =>
		void db.update(deployRecovery).set(patch).where(eq(deployRecovery.appId, r.appId)).run();
	if (!(await reachable(a, `${row.dir}/current`))) return false;
	// a deploy of the user's is at work: when it succeeds there is nothing left to put right
	if (deployRunning('app', row.id)) return false;
	const told = { name: row.name };
	if (!r.switched) {
		// the live release was never touched; what was tried beside it goes
		// but not one an earlier deploy left the visitors with
		await inAppTurn(row.id, async () => {
			if (standbyPort(row.id) === undefined) await deleteProcess(standbyName(row.id), a);
		});
		if (r.releaseDir !== row.currentRelease) await removeHalfMade(a, row, r.releaseDir, db);
		dropRecovery(r.appId, db);
		notify('deploy.recovery', {
			key: row.id,
			severity: 'warning',
			title: say('deploy_cut', told),
			body: say(r.previous ? 'deploy_cut_untouched' : 'deploy_cut_first')
		});
		return true;
	}
	set({ state: 'running' });
	const back = r.previous;
	log.warn({ app: row.id, back, release: r.releaseDir }, 'deploy: putting a cut deploy right');
	try {
		const job = deps.start('app', row.id, {
			kind: back ? 'rollback' : 'resume',
			actor: 'system',
			releaseDir: back ?? r.releaseDir,
			leaveStopped: back !== null && !r.wasRunning,
			recovery: true
		});
		await follow(job, () => undefined);
	} catch (err) {
		// no place for the work yet, or the agent left in the middle: neither says anything of the app
		if (
			isBusy(err) ||
			err instanceof JobConflictError ||
			!(await reachable(a, `${row.dir}/current`))
		) {
			set({ state: 'waiting' });
			return false;
		}
		const why = errMessage(err);
		log.error({ err, app: row.id }, 'deploy: the cut deploy could not be put right');
		set({ state: 'failed', error: why });
		fire(
			'deploy.recovery',
			row.id,
			{ severity: 'critical', title: say('deploy_unrecovered', told), body: why },
			{ db }
		);
		return true;
	}
	if (back && back !== r.releaseDir) await removeHalfMade(a, row, r.releaseDir, db);
	dropRecovery(r.appId, db);
	notify('deploy.recovery', {
		key: row.id,
		severity: 'warning',
		title: say('deploy_cut', told),
		body: say(back ? 'deploy_cut_back' : 'deploy_cut_finished')
	});
	return true;
}

let timer: ReturnType<typeof setTimeout> | null = null;
let working = false;

/** Puts right what is due, then comes back when the next one is. Never throws. */
export async function tendRecoveries(deps: Deps = {}): Promise<void> {
	if (working) return;
	working = true;
	const d: Required<Deps> = {
		db: deps.db ?? getDb(),
		agent: deps.agent ?? realAgent,
		start: deps.start ?? startDeploy,
		now: deps.now ?? (() => new Date())
	};
	const open = () =>
		d.db
			.select()
			.from(deployRecovery)
			.where(inArray(deployRecovery.state, ['waiting', 'running']))
			.orderBy(deployRecovery.nextAt)
			.all();
	try {
		for (const r of open()) {
			if (r.nextAt > d.now().toISOString()) continue;
			const done = await recoverOne(r, d).catch((err: unknown) => {
				log.error({ err, app: r.appId }, 'deploy: recovery failed, tried again');
				return false;
			});
			if (done) continue;
			const attempts = r.attempts + 1;
			d.db
				.update(deployRecovery)
				.set({
					state: 'waiting',
					attempts,
					nextAt: new Date(d.now().getTime() + recoveryWaitMs(r.attempts)).toISOString()
				})
				.where(eq(deployRecovery.appId, r.appId))
				.run();
		}
	} finally {
		working = false;
	}
	const [next] = open();
	if (timer) clearTimeout(timer);
	timer = null;
	if (!next) return;
	const wait = Math.max(500, new Date(next.nextAt).getTime() - d.now().getTime());
	timer = setTimeout(() => void tendRecoveries(deps), wait);
	timer.unref();
}

/**
 * A deploy that could not go back because the agent was away: noted like a deploy the panel's own
 * stop cut, and worked off from now on. The notes used to be made at panel start only, so an agent
 * that restarted in the middle of a deploy left the app as it was (audit 2026-12-23).
 */
export function deployLeftUnfinished(
	appId: string,
	outcome: DeployOutcome,
	deps: Deps = {}
): boolean {
	const u = outcome.unfinished;
	const db = deps.db ?? getDb();
	if (!u || !getApp(appId, db)) return false;
	const known = recoveryOf(appId, db);
	if (known && known.state !== 'failed') return false;
	if (known) dropRecovery(appId, db);
	const at = (deps.now ?? (() => new Date()))().toISOString();
	db.insert(deployRecovery)
		.values({
			appId,
			releaseDir: u.releaseDir,
			previous: u.previous,
			switched: true,
			wasRunning: u.wasRunning,
			state: 'waiting',
			nextAt: at,
			createdAt: at
		})
		.run();
	void tendRecoveries(deps);
	return true;
}

/** A deploy that ended well leaves nothing to put right, whoever started it. */
export function deployEnded(appId: string, outcome: DeployOutcome, db: Db = getDb()): void {
	if (outcome.status !== 'ok' && outcome.status !== 'rolled_back') return;
	dropRecovery(appId, db);
	resolve(
		'deploy.recovery',
		appId,
		{ title: say('deploy_recovered', { name: getApp(appId, db)?.name ?? appId }) },
		{ db }
	);
}

/** For the app's page: what the panel is doing about a cut deploy, or that it could not. */
export function recoveryView(
	appId: string,
	db: Db = getDb()
): { state: RecoveryRow['state']; error: string | null; first: boolean } | null {
	const r = recoveryOf(appId, db);
	return r ? { state: r.state, error: r.error, first: r.previous === null } : null;
}
