// // What a panel that ended during a backup left on the disk, cleared at its next start.
import { type Deps, depsOf } from '#lib/server/backup/backup-runs.js';
import { SQLITE_COPIES } from '#lib/server/backup/backup-selection.js';
import { adoptDump, DUMPS_DIR } from '#lib/server/databases/dumps.js';
import { listDatabases } from '#lib/server/databases/rows.js';
import { dbDump } from '#lib/server/db/schema.js';
import { log } from '#lib/server/log.js';
import { notThere, UNLIMITED_MS } from '#lib/shared/agent/protocol.js';

/** A dump file the panel named itself: one taken on the Databases page, uploaded there, or pulled out of a backup. */
const OWN_DUMP =
	/^(restic-.+|((deploy|load)-)?\d{8}T\d{6}Z(-\d+)?|\d{8}T\d{6}Z-upload-.+)\.[a-z0-9]+$/;

/** One the agent was still writing (agent/src/part-file.ts). */
const HALF_DUMP = /^(restic-.+|restore-.+|((deploy|load)-)?\d{8}T\d{6}Z(-\d+)?)\.[a-z0-9]+\.part$/;

/**
 * Panel start, when no backup runs: what a panel that ended during a backup left on the disk with
 * nothing that lists it. The whole copies of SQLite files a backup reads (they went only when the
 * next backup began, never with the schedule off), and dumps that were still being written. A whole
 * dump no record knows gets one: the panel's database came back out of an older copy, and every dump
 * taken since that copy was deleted at the next start.
 */
export async function sweepBackupLeftovers(
	deps: Deps = {}
): Promise<{ removed: string[]; adopted: string[] }> {
	const { db, a } = depsOf(deps);
	const removed: string[] = [];
	const adopted: string[] = [];
	const remove = (path: string, recursive: boolean) =>
		a.call('fs.delete', { paths: [path], recursive }, { timeoutMs: UNLIMITED_MS }).then(
			() => void removed.push(path),
			(e: unknown) => {
				if (!notThere(e))
					log.warn({ err: e, path }, 'backup: a leftover of a cut backup is not removed');
			}
		);
	const copies = await a
		.call('fs.list', { path: SQLITE_COPIES(), hidden: true, limit: 1 })
		.catch(() => null);
	if (copies) await remove(SQLITE_COPIES(), true);
	const recorded = new Set(
		db
			.select({ path: dbDump.path })
			.from(dbDump)
			.all()
			.map((d) => d.path)
	);
	for (const row of listDatabases(db)) {
		const dir = `${DUMPS_DIR()}/${row.id}`;
		const list = await a.call('fs.list', { path: dir, hidden: true }).catch(() => null);
		const files = (list?.entries ?? []).filter((f) => f.type === 'file');
		for (const f of files) if (HALF_DUMP.test(f.name)) await remove(`${dir}/${f.name}`, false);
		const unknown = files.filter(
			(f) => !f.name.endsWith('.part') && OWN_DUMP.test(f.name) && !recorded.has(`${dir}/${f.name}`)
		);
		// the oldest first: the list shows them in the order of their records
		for (const f of unknown.sort((x, y) => x.mtime.localeCompare(y.mtime))) {
			adoptDump(row, `${dir}/${f.name}`, f, db);
			adopted.push(`${dir}/${f.name}`);
		}
	}
	return { removed, adopted };
}
