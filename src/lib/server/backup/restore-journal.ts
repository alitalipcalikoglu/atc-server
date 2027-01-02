// A restore in place writes down, before each change, the step that takes it back. When the panel
// ends in the middle (a crash, a restart, the power), the next start takes the written steps back in
// reverse: the folders that were set aside come back, the half-copied ones go, the records are the
// old ones again and the web server follows. Steps that are not data (containers, a database to
// provision again) are named in a notification for the admin to look at.
import { applyWalls, followWalls } from '#lib/server/walls/limits.js';
import { stopAndRemove } from '#lib/server/docker/container-ops.js';
import { inAppTurn } from '#lib/server/apps/app-turn.js';
import { MAIL_STACK } from '#lib/shared/mail-stack.js';
import { holdMail } from '#lib/server/mail/turn.js';
import { errMessage } from '#lib/shared/error-message.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { eq } from 'drizzle-orm';
import { agent as realAgent, type AgentLike } from '#lib/server/agent/client.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { onDisk } from '#lib/server/db/durable.js';
import {
	app,
	database,
	deployHook,
	site,
	stack,
	imageApp,
	storeInstall,
	storeTemplate
} from '#lib/server/db/schema.js';
import { databaseBack } from '#lib/server/databases/containers.js';
import { getDatabase } from '#lib/server/databases/rows.js';
import { getApp } from '#lib/server/apps/apps.js';
import { removeProcesses } from '#lib/server/apps/app-account.js';
import { defaultRunners, type Runners } from '#lib/server/apps/deploy-jobs.js';
import { putDockerBack } from '#lib/server/backup/restore-docker-back.js';
import { deploysBack } from '#lib/server/apps/deploy-restore.js';
import { changedSince, mergeBack } from '#lib/server/backup/undo-merge.js';
import { putPartBack, putRowsBack } from '#lib/server/backup/restore-panel.js';
import * as m from '#lib/paraglide/messages.js';
import { composeRun } from '#lib/server/docker/compose-run.js';
import { log } from '#lib/server/log.js';
import { notify } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import { exists, remove } from '#lib/server/backup/restore-context.js';
import { startAgain } from '#lib/server/backup/restore-folder.js';
import { applyCaddy } from '#lib/server/caddy/load.js';
import { deleteSetting, getSetting, setSetting } from '#lib/server/settings.js';
import type { JournalStep, UndoJournal } from '#lib/server/backup/undo.js';
import { notThere } from '#lib/shared/agent/protocol.js';

/** The journal of the restore that runs in this process: the start's recovery leaves it alone. */
let live: string | null = null;
/** Tests: the panel started again, and the restore that hung in the old one runs no more. */
export const forgetRunningRestore = (): void => void (live = null);

/** The journal of one restore in place: started, written at every step, dropped when it ended. */
export function restoreJournal(
	item: string,
	db: Db,
	now: () => Date
): UndoJournal & { end: () => Promise<void>; keep: () => void } {
	const startedAt = now().toISOString();
	live = startedAt;
	return {
		// written in the caller's transaction when there is one; on the disk only once it ended
		save: (steps: JournalStep[]) => setSetting('restore_journal', { item, startedAt, steps }, db),
		saved: () => onDisk(db),
		/**
		 * Over: the journal goes, and it is on the disk that it went before anything it named is
		 * cleaned up. A journal that came back after a power cut would take a finished restore back.
		 */
		end: async () => {
			deleteSetting('restore_journal', db);
			if (live === startedAt) live = null;
			await onDisk(db);
		},
		/** Some steps could not be taken back: the next start and the next restore try them again. */
		keep: () => {
			if (live === startedAt) live = null;
		}
	};
}

const TABLES = { site, app, database } as const;

type Deps = {
	db?: Db;
	agent?: AgentLike;
	caddy?: (db: Db) => Promise<unknown>;
	runners?: Runners;
};

/** Takes away what the restore made at a path, and nothing else. */
async function removeMade(
	step: Extract<JournalStep, { op: 'remove' }>,
	a: AgentLike
): Promise<void> {
	// the only copy of data that still waits to go back: nothing goes before it did
	for (const keep of step.keepWhile ?? [])
		if (await exists(a, keep)) throw new Error(m.restore_error_kept({ path: keep }));
	const there = await a
		.call('fs.stat', { path: step.path }, { timeoutMs: 20_000 })
		.catch((e: unknown) => (gone(e), null));
	if (!there) return;
	// what is at the path now is not what the restore made (the old one came back in its place
	// before the panel ended): it stays
	if (step.id && there.id && there.id !== step.id)
		throw new Error(m.restore_error_not_ours({ path: step.path }));
	await remove(a, step.path, step.real);
}

/**
 * One step taken back; each is safe to run again (a second start after a cut first one). Returns
 * what a person has to look at when the step is over all the same (an app that does not come up).
 */
export async function takeBack(
	step: JournalStep,
	a: AgentLike,
	db: Db,
	emit: (line: string) => void = (line) => log.info({ line }, 'restore: taking back'),
	runners: Runners = defaultRunners,
	/** Marks the step done in the journal, in the transaction of the records it writes. */
	done: () => void = () => undefined
): Promise<string | void> {
	const kept = (what: string, columns: readonly string[]) => {
		if (columns.length) emit(`-- ${what}: changed since the restore, kept: ${columns.join(', ')}`);
	};
	switch (step.op) {
		case 'rename':
			// already back, or never moved
			if (!(await exists(a, step.from))) return;
			// both there: something else took the place, and only a person can tell which one stays
			if (await exists(a, step.to)) throw new Error(`${step.to} is there and so is ${step.from}`);
			await a.call('fs.rename', {
				from: step.from,
				to: step.to,
				overwrite: false,
				real: step.real
			});
			return;
		case 'remove':
			return removeMade(step, a);
		case 'row': {
			const table = TABLES[step.table];
			const before = step.before;
			const columns = db.transaction((tx) => {
				done();
				// a record the restore made goes; tasks and links made for it go with it. One
				// changed since it was made stays, with what was changed
				if (!before) {
					const there = tx.select().from(table).where(eq(table.id, step.id)).get() as
						Record<string, unknown> | undefined;
					const changed = there && step.wrote ? changedSince(there, step.wrote) : [];
					if (changed.length) return changed;
					return void tx.delete(table).where(eq(table.id, step.id)).run();
				}
				// the old values written over the record, never deleted and made again: what points at it
				// (tasks, sites, dumps, deploy recoveries) would be deleted with it. A column
				// changed since the restore wrote it keeps the newer value
				const there = tx.select().from(table).where(eq(table.id, step.id)).get() as
					Record<string, unknown> | undefined;
				const { row, kept } = mergeBack(before, there, step.wrote);
				if (there) tx.update(table).set(row).where(eq(table.id, step.id)).run();
				else
					tx.insert(table)
						.values(row as never)
						.run();
				return kept;
			});
			kept(`${step.table} ${step.id}`, columns ?? []);
			// before the steps that start it again: the limits it has now, or none any more
			if (step.table === 'app')
				await applyWalls(db, a).catch((err: unknown) =>
					emit(`!! the limits of the apps are not as they were yet: ${errMessage(err)}`)
				);
			return;
		}
		case 'panel':
			if (step.rows || step.changed)
				// marked done by the step's end, after the server follows the records again
				// (Caddy, WireGuard, tasks): a failure there runs the step again, which the hashes make
				// safe to repeat
				return kept(
					step.part,
					await putRowsBack(step.part, step.rows ?? [], step.changed ?? [], db)
				);
			// written before 1.46.0: the whole part as it was
			return putPartBack(step.part, step.tables ?? [], step.settings ?? [], db);
		case 'deploys':
			return deploysBack(step.kind, step.id, step.aside, db, done);
		case 'app-start': {
			// the record is the old one again by now (its step ran before this one)
			const row = getApp(step.app, db);
			if (!row || step.stopped) return;
			// deployed since: what runs now is what the admin wants, not what the journal remembers
			if (row.currentRelease !== step.release) return;
			// Files and records are back by now; whether the app comes up is its own matter. Audit
			// 2026-12-23: an app that was broken before the restore failed this step for ever, which
			// kept every other restore from starting and put the app back on this release at each
			// start of the panel.
			const why = await runners
				.app(row, { kind: 'rollback', actor: 'restore', releaseDir: step.release }, emit)
				.then(
					(r) => (r.status === 'ok' ? null : (r.error ?? r.status)),
					(e: unknown) => errMessage(e)
				);
			if (why === null) return;
			const note = `${row.name} was put back as it was, but does not start: ${why}`;
			emit(`-- ${note}`);
			return note;
		}
		case 'docker-back':
			return putDockerBack(step, { a, emit });
		case 'delete': {
			const [table, key] = DELETABLE[step.table];
			db.transaction(() => {
				done();
				db.delete(table).where(eq(key, step.key)).run();
			});
			if (step.table === 'stack') followWalls(db, a);
			return;
		}
		case 'db-provision': {
			// written before 1.62.7, when the old container was removed. The record is the old one
			// again by now (its step ran before this one); before: a container that was
			// still there, or made by a first try, failed every later try on its name
			const row = getDatabase(step.id, db);
			if (row) await databaseBack(step.id, row.containerName, undefined, { agent: a, db, emit });
			return;
		}
		case 'db-back':
			return databaseBack(step.id, step.name, step.aside, { agent: a, db, emit });
		case 'container-remove':
			await stopAndRemove(a, step.name, gone).catch(gone);
			if (step.volume)
				await a
					.call('docker.volume.remove', { name: step.volume }, { timeoutMs: 60_000 })
					.catch(gone);
			return;
		case 'compose-down':
			if (!(await exists(a, step.dir))) return;
			await composeRun(a, { project: step.project, dir: step.dir, verb: 'down' });
			return;
		case 'containers-restart':
			return startAgain(a, step.names);
		case 'pm2-remove':
			return inAppTurn(step.app, () => removeProcesses(step.app, a));
		default:
			return;
	}
}

/** Records a restore may have added, by the column that names them. */
const DELETABLE = {
	stack: [stack, stack.name],
	storeInstall: [storeInstall, storeInstall.stack],
	imageApp: [imageApp, imageApp.stack],
	storeTemplate: [storeTemplate, storeTemplate.id],
	deployHook: [deployHook, deployHook.id]
} as const;

/** Taken back already, or never there: a step run a second time finds nothing to do. */
const gone = (e: unknown): void => {
	if (!notThere(e)) throw e;
};

let running: Promise<unknown> = Promise.resolve();

const MAIL_ITEMS = [`docker:stack:${MAIL_STACK}`, 'panel:mail'];
/** Whether the restore of this item changes the mail server: nothing else may do so meanwhile. */
export const touchesMail = (item: string | undefined): boolean =>
	MAIL_ITEMS.some((i) => item === `place:${i}`);

/**
 * Panel start, and before each restore: takes back a restore the panel's end cut short. Each step
 * taken back is written down as done before the next one: a panel that ends during this does not
 * take it back twice. At the first step that fails the rest wait, since they may need it; the
 * journal stays for the next try. Returns what could not be taken back and the steps that need a
 * look; null when there was nothing to do. `tell`: say so when steps are left (the last try).
 */
export function endInterruptedRestore(
	deps: Deps & { tell?: boolean } = {}
): Promise<{ failed: string[]; look: string[] } | null> {
	const next = running.then(() => {
		const journal = getSetting('restore_journal', deps.db ?? getDb());
		const cut = journal !== undefined && journal.startedAt !== live;
		return cut && touchesMail(journal.item)
			? holdMail(() => takeBackJournal(deps))
			: takeBackJournal(deps);
	});
	running = next.catch(() => undefined);
	return next;
}

async function takeBackJournal({
	tell = true,
	...deps
}: Deps & { tell?: boolean }): Promise<{ failed: string[]; look: string[] } | null> {
	const db = deps.db ?? getDb();
	const a = deps.agent ?? realAgent;
	const journal = getSetting('restore_journal', db);
	// none, or the one of the restore running right now
	if (!journal || journal.startedAt === live) return null;
	log.warn({ item: journal.item, steps: journal.steps.length }, 'restore: cut short, taken back');
	const steps = journal.steps.map((s) => ({ ...s }));
	const write = async () => {
		setSetting('restore_journal', { ...journal, steps }, db);
		await onDisk(db);
	};
	const failed: string[] = [];
	const look: string[] = [];
	const notes: (typeof steps)[number][] = [];
	let caddy: (typeof steps)[number] | null = null;
	for (const step of [...steps].reverse()) {
		if (step.done) continue;
		if (step.op === 'note') {
			look.push(step.label);
			notes.push(step);
			continue;
		}
		if (step.op === 'caddy') {
			caddy = step;
			continue;
		}
		try {
			const note = await takeBack(step, a, db, undefined, deps.runners, () => {
				step.done = true;
				setSetting('restore_journal', { ...journal, steps }, db);
			});
			if (note) look.push(note);
		} catch (err) {
			// the step's label and kind only: its data may hold what a container was given (secrets)
			log.error({ err, step: step.label, op: step.op }, 'restore: a step could not be taken back');
			failed.push(`${step.label}: ${errMessage(err)}`);
			break;
		}
		step.done = true;
		await write();
	}
	// once, after the records are the old ones again
	if (caddy && failed.length === 0)
		await (deps.caddy ?? applyCaddy)(db).then(
			() => void (caddy.done = true),
			(err: unknown) => {
				failed.push(`web server: ${errMessage(err)}`);
			}
		);
	if (failed.length > 0 && !tell) {
		await write();
		return { failed, look };
	}
	// named once: the next try does not tell about them again
	for (const n of notes) n.done = true;
	if (failed.length === 0) {
		deleteSetting('restore_journal', db);
		await onDisk(db);
	} else await write();
	notify(
		'restore.interrupted',
		{
			key: journal.item,
			severity: failed.length > 0 || look.length > 0 ? 'critical' : 'warning',
			title: say(failed.length > 0 ? 'restore_cut_kept' : 'restore_cut', { item: journal.item }),
			body:
				failed.length > 0
					? say('restore_cut_kept_body', { steps: [...failed, ...look].join('; ') })
					: look.length > 0
						? say('restore_cut_look', { steps: look.join('; ') })
						: say('restore_cut_back'),
			data: { item: journal.item, failed, look }
		},
		{ db }
	);
	return { failed, look };
}

/**
 * The restore that could not be taken back and still waits: what it was and the steps that are
 * left. Null when there is none, or when it is the one that runs right now.
 */
export function pendingRestore(db: Db = getDb()): { item: string; steps: string[] } | null {
	const journal = getSetting('restore_journal', db);
	if (!journal || journal.startedAt === live) return null;
	const steps = journal.steps.filter((s) => !s.done && s.op !== 'note' && s.op !== 'caddy');
	return { item: journal.item, steps: steps.map((s) => s.label) };
}

/**
 * Gives up on taking it back: the journal goes, with the steps that are left. For the admin who
 * has put right by hand what a step keeps failing on; nothing else lets the next restore start.
 */
export function dropPendingRestore(db: Db = getDb()): Promise<{ item: string; steps: string[] }> {
	const next = running.then(async () => {
		const pending = pendingRestore(db);
		if (!pending) return { item: '', steps: [] };
		log.warn(pending, 'restore: the admin gave up on taking it back');
		deleteSetting('restore_journal', db);
		await onDisk(db);
		return pending;
	});
	running = next.catch(() => undefined);
	return next;
}

/** Waits between the tries at start: the agent may come up a little after the panel. */
const BOOT_WAITS_MS = [0, 5_000, 30_000, 120_000, 600_000];

/** Panel start: tries again while steps fail, and tells the admin after the last try. */
export async function endInterruptedRestoreOnBoot(
	deps: Deps = {},
	waits: readonly number[] = BOOT_WAITS_MS
): Promise<void> {
	for (const [i, wait] of waits.entries()) {
		if (wait > 0) await sleep(wait);
		const last = i === waits.length - 1;
		// also when it could not begin: work on the mail server is under way
		const r = await endInterruptedRestore({ ...deps, tell: last }).catch((err: unknown) => {
			if (last) throw err;
			return { failed: [errMessage(err)] };
		});
		if (!r || r.failed.length === 0) return;
	}
}
