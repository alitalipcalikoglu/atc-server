// A restore in place writes down, before each change, the step that takes it back. When the panel
// ends in the middle (a crash, a restart, the power), the next start takes the written steps back in
// reverse: the folders that were set aside come back, the half-copied ones go, the records are the
// old ones again and the web server follows. Steps that are not data (containers, a database to
// provision again) are named in a notification for the admin to look at.
import { eq } from 'drizzle-orm';
import { agent as realAgent, type AgentLike } from '#lib/server/agent/client.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { onDisk } from '#lib/server/db/durable.js';
import { app, database, site } from '#lib/server/db/schema.js';
import { log } from '#lib/server/log.js';
import { notify } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import { applyCaddy } from '#lib/server/sites.js';
import { deleteSetting, getSetting, setSetting } from '#lib/server/settings.js';
import type { JournalStep, UndoJournal } from '#lib/server/undo.js';
import { UNLIMITED_MS } from '#lib/shared/agent/protocol.js';

/** The journal of one restore in place: started, written at every step, dropped when it ended. */
export function restoreJournal(
	item: string,
	db: Db,
	now: () => Date
): UndoJournal & { end: () => void } {
	const startedAt = now().toISOString();
	let flushed: Promise<void> = Promise.resolve();
	return {
		save: (steps: JournalStep[]) => {
			setSetting('restore_journal', { item, startedAt, steps }, db);
			flushed = onDisk(db);
		},
		saved: () => flushed,
		end: () => deleteSetting('restore_journal', db)
	};
}

const TABLES = { site, app, database } as const;

type Deps = { db?: Db; agent?: AgentLike; caddy?: (db: Db) => Promise<unknown> };

const exists = (a: AgentLike, path: string): Promise<boolean> =>
	a.call('fs.stat', { path }, { timeoutMs: 20_000 }).then(
		() => true,
		() => false
	);

/** One step taken back; each is safe to run again (a second start after a cut first one). */
async function takeBack(step: JournalStep, a: AgentLike, db: Db): Promise<void> {
	switch (step.op) {
		case 'rename':
			// only while the copy aside is there and its place is free again
			if ((await exists(a, step.from)) && !(await exists(a, step.to)))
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
			db.transaction((tx) => {
				tx.delete(table).where(eq(table.id, step.id)).run();
				// the row as it was before the restore; written back as it was read
				if (step.before)
					tx.insert(table)
						.values(step.before as never)
						.run();
			});
			return;
		}
		default:
			return;
	}
}

/**
 * Panel start: takes back a restore the panel's end cut short. Returns what could not be taken back
 * and the steps that need a look; empty when there was nothing to do.
 */
export async function endInterruptedRestore(
	deps: Deps = {}
): Promise<{ failed: string[]; look: string[] } | null> {
	const db = deps.db ?? getDb();
	const a = deps.agent ?? realAgent;
	const journal = getSetting('restore_journal', db);
	if (!journal) return null;
	log.warn({ item: journal.item, steps: journal.steps.length }, 'restore: cut short, taken back');
	const failed: string[] = [];
	const look: string[] = [];
	let caddy = false;
	for (const step of [...journal.steps].reverse()) {
		if (step.op === 'note') {
			look.push(step.label);
			continue;
		}
		if (step.op === 'caddy') {
			caddy = true;
			continue;
		}
		try {
			await takeBack(step, a, db);
		} catch (err) {
			log.error({ err, step }, 'restore: a step could not be taken back');
			failed.push(`${step.label}: ${err instanceof Error ? err.message : String(err)}`);
		}
	}
	// once, after the records are the old ones again
	if (caddy)
		await (deps.caddy ?? applyCaddy)(db).catch((err: unknown) => {
			failed.push(`web server: ${err instanceof Error ? err.message : String(err)}`);
		});
	deleteSetting('restore_journal', db);
	await onDisk(db);
	notify(
		'restore.interrupted',
		{
			key: journal.item,
			severity: failed.length > 0 || look.length > 0 ? 'critical' : 'warning',
			title: say('restore_cut', { item: journal.item }),
			body:
				failed.length > 0 || look.length > 0
					? say('restore_cut_look', { steps: [...failed, ...look].join('; ') })
					: say('restore_cut_back'),
			data: { item: journal.item, failed, look }
		},
		{ db }
	);
	return { failed, look };
}
