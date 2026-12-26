// A rehearsal of the restore, run with the check of a repository. The check reads packs and says
// they are whole; it does not say that what is in them can be put back. Here the newest backup of
// this server is taken as a restore would take it: its parts are looked up, the copy of the panel's
// database is read out of it and opened, and every database dump is seen not to be empty. Without
// it the first restore anybody tried was the one that was needed (audit 2026-12-23).
import { errMessage } from '#lib/shared/error-message.js';
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { userInfo } from 'node:os';
import type { AgentLike } from '#lib/server/agent/client.js';
import { VIEW_DIR } from '#lib/server/backup/archive-use.js';
import type { BackupRepo } from '#lib/server/backup/backup-repos.js';
import { partsOf, WARM_TAG } from '#lib/server/backup/backup-runs.js';
import { damagedDump, STACK_TAG_PREFIX } from '#lib/backups.js';
import { PANEL_COPY } from '#lib/server/backup/backup-selection.js';
import { fake } from '#lib/server/fake.js';
import { ownHostnames } from '#lib/server/panel/own-hostnames.js';
import { quickCheckAside } from '#lib/server/db/care.js';
import type { Db } from '#lib/server/db/index.js';
import { UNLIMITED_MS } from '#lib/shared/agent/protocol.js';
import type { ResticSnapshot } from '#lib/shared/agent/ops.js';

export type Rehearsal = {
	/** The file snapshot of the backup that was rehearsed; null when the repository has none. */
	filesId: string | null;
	/** What could not be put back, in words for the run's record; empty when all is well. */
	problems: string[];
	/** What was looked at. */
	checked: string[];
};

const short = (id: string) => id.slice(0, 8);

/**
 * `snapshots`: the list of the repository, newest first.
 */
export async function rehearse(
	repo: BackupRepo,
	snapshots: readonly ResticSnapshot[],
	{
		db,
		a,
		signal,
		emit,
		check = quickCheckAside
	}: {
		db: Db;
		a: AgentLike;
		signal: AbortSignal;
		emit: (line: string) => void;
		check?: (file: string) => Promise<string[]>;
	}
): Promise<Rehearsal> {
	const own = ownHostnames(db);
	// a backup of one stack (before a store update) is no backup of the server
	const files = snapshots.find(
		(s) =>
			own.has(s.hostname) &&
			s.tags.includes('files') &&
			!s.tags.includes(WARM_TAG) &&
			!s.tags.some((t) => t.startsWith(STACK_TAG_PREFIX))
	);
	if (!files) {
		emit('rehearsal: the repository has no backup of this server yet');
		return { filesId: null, problems: [], checked: [] };
	}
	emit(`rehearsal: the backup of ${files.time} (${short(files.id)})`);
	const problems: string[] = [];
	const checked: string[] = [];
	const byId = new Map(snapshots.map((s) => [s.id, s]));

	// the parts, as a restore puts them together
	const parts = partsOf(repo.id, files.id, db);
	if (parts === null) emit('rehearsal: the parts of this backup are not on record here');
	for (const id of parts ?? []) {
		const part = byId.get(id);
		if (!part) {
			problems.push(`part ${short(id)} of the newest backup is not in the repository`);
			continue;
		}
		// a dump is one file read from a command: an empty one is a database that was not saved
		if (part.tags.includes('db') && part.summary && part.summary.totalBytesProcessed === 0)
			problems.push(`the database dump ${short(id)} (${part.paths.join(', ')}) is empty`);
		if (damagedDump(part))
			problems.push(
				`the database dump ${short(id)} (${part.paths.join(', ')}) lost data in a repair: it is not restored`
			);
	}
	checked.push(`${parts?.size ?? 0} parts`);

	// the copy of the panel's database: read out of the backup and opened
	// the stand-in for restic of the browser tests keeps no files: the copy on the disk is read
	const standIn = fake() && check === quickCheckAside;
	if (!standIn || existsSync(PANEL_COPY())) {
		const dir = VIEW_DIR();
		const out = `${dir}/rehearsal-${repo.id}.db`;
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		rmSync(out, { force: true });
		try {
			if (standIn) copyFileSync(PANEL_COPY(), out);
			else {
				await a.call(
					'restic.dump',
					{ repo: repo.spec, snapshot: files.id, path: PANEL_COPY(), outFile: out },
					{ timeoutMs: UNLIMITED_MS, signal }
				);
				// the agent writes as root; the panel opens it
				await a.call('fs.chown', { path: out, user: userInfo().username, recursive: false });
			}
			const answer = await check(out);
			if (answer.length !== 1 || answer[0] !== 'ok')
				problems.push(`the copy of the panel database does not open whole: ${answer.join('; ')}`);
			checked.push('panel database');
		} catch (e) {
			signal.throwIfAborted();
			problems.push(
				`the copy of the panel database cannot be read out of the backup: ${errMessage(e)}`
			);
		} finally {
			rmSync(out, { force: true });
			if (!standIn)
				await a.call('fs.delete', { paths: [out], recursive: false }).catch(() => undefined);
		}
	}
	for (const p of problems) emit(`rehearsal: ${p}`);
	if (problems.length === 0) emit(`rehearsal: ${checked.join(', ')} can be put back`);
	return { filesId: files.id, problems, checked };
}
