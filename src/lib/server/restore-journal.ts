// A restore in place writes down, before each change, the step that takes it back. When the panel
// ends in the middle (a crash, a restart, the power), the next start takes the written steps back in
// reverse: the folders that were set aside come back, the half-copied ones go, the records are the
// old ones again and the web server follows. Steps that are not data (containers, a database to
// provision again) are named in a notification for the admin to look at.
import { setTimeout as sleep } from 'node:timers/promises';
import { eq } from 'drizzle-orm';
import { agent as realAgent, type AgentLike } from '#lib/server/agent/client.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { onDisk } from '#lib/server/db/durable.js';
import { app, database, site, stack, storeInstall, storeTemplate } from '#lib/server/db/schema.js';
import { getDatabase, provisionDatabase } from '#lib/server/databases.js';
import { removeProcesses } from '#lib/server/apps.js';
import { untilDone } from '#lib/server/jobs.js';
import { putPartBack } from '#lib/server/restore-panel.js';
import { STACK_FILE } from '#lib/server/stacks.js';
import { log } from '#lib/server/log.js';
import { notify } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import { exists } from '#lib/server/restore-context.js';
import { applyCaddy } from '#lib/server/sites.js';
import { deleteSetting, getSetting, setSetting } from '#lib/server/settings.js';
import type { JournalStep, UndoJournal } from '#lib/server/undo.js';
import { AgentError, UNLIMITED_MS } from '#lib/shared/agent/protocol.js';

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
	let flushed: Promise<void> = Promise.resolve();
	return {
		save: (steps: JournalStep[]) => {
			setSetting('restore_journal', { item, startedAt, steps }, db);
			flushed = onDisk(db);
		},
		saved: () => flushed,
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

type Deps = { db?: Db; agent?: AgentLike; caddy?: (db: Db) => Promise<unknown> };

/** One step taken back; each is safe to run again (a second start after a cut first one). */
async function takeBack(step: JournalStep, a: AgentLike, db: Db): Promise<void> {
	switch (step.op) {
		case 'rename':
			// already back, or never moved
			if (!(await exists(a, step.from))) return;
			// both there: something else took the place, and only a person can tell which one stays
			if (await exists(a, step.to)) throw new Error(`${step.to} is there and so is ${step.from}`);
			await a.call('fs.rename', { from: step.from, to: step.to, overwrite: false });
			return;
		case 'remove':
			if (await exists(a, step.path))
				await a.call(
					'fs.delete',
					{ paths: [step.path], recursive: true },
					{ timeoutMs: UNLIMITED_MS }
				);
			return;
		case 'row': {
			const table = TABLES[step.table];
			const before = step.before;
			db.transaction((tx) => {
				// a record the restore made goes; tasks and links made for it go with it
				if (!before) return void tx.delete(table).where(eq(table.id, step.id)).run();
				// the old values written over the record, never deleted and made again: what points at it
				// (tasks, sites, dumps, deploy recoveries) would be deleted with it
				const there = tx.select({ id: table.id }).from(table).where(eq(table.id, step.id)).get();
				if (there) tx.update(table).set(before).where(eq(table.id, step.id)).run();
				else
					tx.insert(table)
						.values(before as never)
						.run();
			});
			return;
		}
		case 'panel':
			return putPartBack(step.part, step.tables, step.settings, db);
		case 'delete': {
			const [table, key] = DELETABLE[step.table];
			db.delete(table).where(eq(key, step.key)).run();
			return;
		}
		case 'db-provision': {
			// the record is the old one again by now (its step ran before this one)
			const row = getDatabase(step.id, db);
			if (row) await untilDone(() => provisionDatabase(row, { agent: a }));
			return;
		}
		case 'container-remove':
			for (const action of ['stop', 'remove'] as const)
				await a
					.call(
						'docker.container.action',
						{ id: step.name, action, timeoutSec: 60 },
						{ timeoutMs: 180_000 }
					)
					.catch(gone);
			if (step.volume)
				await a
					.call('docker.volume.remove', { name: step.volume }, { timeoutMs: 60_000 })
					.catch(gone);
			return;
		case 'compose-down':
			if (!(await exists(a, step.dir))) return;
			await a.call(
				'docker.compose',
				{
					project: step.project,
					dir: step.dir,
					file: STACK_FILE,
					verb: 'down',
					removeVolumes: false
				},
				{ timeoutMs: 30 * 60_000 }
			);
			return;
		case 'pm2-remove':
			return removeProcesses(step.app, a);
		default:
			return;
	}
}

/** Records a restore may have added, by the column that names them. */
const DELETABLE = {
	stack: [stack, stack.name],
	storeInstall: [storeInstall, storeInstall.stack],
	storeTemplate: [storeTemplate, storeTemplate.id]
} as const;

/** Taken back already, or never there: a step run a second time finds nothing to do. */
const gone = (e: unknown): void => {
	if (!(e instanceof AgentError && e.code === 'not_found')) throw e;
};

let running: Promise<unknown> = Promise.resolve();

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
	const next = running.then(() => takeBackJournal(deps));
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
			await takeBack(step, a, db);
		} catch (err) {
			log.error({ err, step }, 'restore: a step could not be taken back');
			failed.push(`${step.label}: ${err instanceof Error ? err.message : String(err)}`);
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
				failed.push(`web server: ${err instanceof Error ? err.message : String(err)}`);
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

/** Waits between the tries at start: the agent may come up a little after the panel. */
const BOOT_WAITS_MS = [0, 5_000, 30_000, 120_000, 600_000];

/** Panel start: tries again while steps fail, and tells the admin after the last try. */
export async function endInterruptedRestoreOnBoot(
	deps: Deps = {},
	waits: readonly number[] = BOOT_WAITS_MS
): Promise<void> {
	for (const [i, wait] of waits.entries()) {
		if (wait > 0) await sleep(wait);
		const r = await endInterruptedRestore({ ...deps, tell: i === waits.length - 1 });
		if (!r || r.failed.length === 0) return;
	}
}
