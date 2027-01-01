// What every restore in place works with, and the folder swap sites, apps and stacks share.
import { readFile } from 'node:fs/promises';
import { agent } from '#lib/server/agent/client.js';
import type { Archive } from '#lib/server/backup/archive.js';
import type { BackupRepo } from '#lib/server/backup/backup-repos.js';
import { RESTORING, SET_ASIDE, SQLITE_COPIES } from '#lib/server/backup/backup-selection.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import type { Db } from '#lib/server/db/index.js';
import { defaultRunners, type Runners } from '#lib/server/apps/deploy-jobs.js';
import type { Undo } from '#lib/server/backup/undo.js';
import type { ResticSnapshot } from '#lib/shared/agent/ops.js';
import { notThere, UNLIMITED_MS } from '#lib/shared/agent/protocol.js';
import { mountsWithin, parseMounts } from '#lib/shared/node/disk-ask.js';
import { realPathsBy } from '#lib/server/host/files.js';
import * as m from '#lib/paraglide/messages.js';

export type RestoreContext = {
	archive: Archive;
	db: Db;
	/** Files, processes and containers of this server. */
	a: AgentLike;
	/** restic; another stand-in than `a` in the E2E runs. */
	restic: AgentLike;
	repo: BackupRepo | null;
	/** The database and Docker snapshots taken in the same backup. */
	snapshots: ResticSnapshot[];
	actor: string;
	/** An image the registry no longer has: take what its tag points to today instead of stopping. */
	newerImages: boolean;
	/** Makes the names of temporary folders unique. */
	stamp: string;
	emit: (line: string) => void;
	/**
	 * What of the backup did not come back although the restore ends well, as sentences. Its outcome
	 * is then a warning that names them (`lacks`).
	 */
	missing: string[];
	/** Folders of the plan that came back before this item, in the same restore. */
	folders: ReadonlySet<string>;
	undo: Undo;
	/** Runs after everything succeeded: what was set aside is deleted. */
	finish: (() => Promise<unknown>)[];
	runners: Runners;
};
/** Notes what of the backup is not there when the restore has ended, in its log and its outcome. */
export function lacks(ctx: Pick<RestoreContext, 'emit' | 'missing'>, what: string): void {
	ctx.emit(`!! ${what}`);
	ctx.missing.push(what);
}
export const defaultAgent: AgentLike = agent;
export { defaultRunners };

/**
 * Whether a path is there. Only the agent's "not found" says no: a timeout or a lost connection is an
 * error, never "missing", or a step that takes a restore back would skip a folder that is there.
 */
export const exists = (a: AgentLike, path: string): Promise<boolean> =>
	a.call('fs.stat', { path }, { timeoutMs: 20_000 }).then(
		() => true,
		(e: unknown) => {
			if (notThere(e)) return false;
			throw e;
		}
	);
/** `real`: the folders on the way have to be themselves, none of them a link. */
export const remove = (a: AgentLike, path: string, real?: true): Promise<unknown> =>
	a.call(
		'fs.delete',
		{ paths: [path], recursive: true, ...(real ? { below: '/' } : {}) },
		{ timeoutMs: UNLIMITED_MS }
	);

/**
 * Puts the whole copies of SQLite files over the ones that were read while somebody wrote to them.
 * `root` holds the files of a backup, `dir` is where the folder was on the server, `to` where it is
 * now. Backups from before there were such copies have none.
 */
export async function wholeSqlite(
	ctx: Pick<RestoreContext, 'a' | 'emit' | 'missing'>,
	root: string,
	dir: string,
	to: string
): Promise<void> {
	const { a, emit } = ctx;
	const from = `${root}${SQLITE_COPIES()}${dir}`;
	if (!(await exists(a, from))) return;
	const { files, skipped = [] } = await a.call(
		'sqlite.putBack',
		{ from, to },
		{ timeoutMs: UNLIMITED_MS }
	);
	for (const f of files) emit(`-- SQLite ${f}`);
	// such a database is as the backup read it while it was written to
	for (const s of skipped) lacks(ctx, m.restore_missing_sqlite({ path: s.path, reason: s.reason }));
}

/** What is at `path` (`dev:ino`): a restore's undo removes only what it made. */
export async function idOf(a: AgentLike, path: string): Promise<string | undefined> {
	return (await a.call('fs.stat', { path }, { timeoutMs: 20_000 })).id;
}

/**
 * Everything the restore put in place is on the disk. Before its journal ends and the old folders
 * go: files still in the kernel's memory were empty after a power cut, with nothing to go back to.
 */
export async function wholeOnDisk(ctx: Pick<RestoreContext, 'a' | 'undo'>): Promise<void> {
	const paths = [...new Set(ctx.undo.paths())];
	if (paths.length) await ctx.a.call('fs.sync', { paths }, { timeoutMs: 600_000 });
}

/**
 * Ends the restore while nothing is changed yet when a disk is mounted in one of the folders it
 * sets aside: the mount would move along with the old folder (before: the restore ended
 * as done, and the disk of the app was under a name nobody looks at).
 */
export async function assertNoMounts(
	folders: readonly string[],
	table: () => Promise<string> = () => readFile('/proc/self/mountinfo', 'utf8')
): Promise<void> {
	const points = parseMounts(
		await table().catch((e: NodeJS.ErrnoException) => {
			// no such table outside Linux
			if (e.code === 'ENOENT') return '';
			throw e;
		})
	).map((x) => x.point);
	const mounted = [...new Set(folders.flatMap((f) => mountsWithin(points, f)))];
	if (mounted.length)
		throw new Error(m.restore_error_mounted({ paths: mounted.join(', '), count: mounted.length }));
}

/** Moves a folder away under a name of its own until everything succeeded; an undo brings it back. */
export async function setAside(ctx: RestoreContext, dir: string, real?: true): Promise<void> {
	const { a, undo, emit } = ctx;
	const aside = `${dir}${SET_ASIDE}${ctx.stamp}`;
	emit(`-- set aside ${dir}`);
	// written down before the move: a panel that ends right after it still brings the folder back
	await undo.add(`bring back ${dir}`, { op: 'rename', from: aside, to: dir, real });
	await a.call('fs.rename', { from: dir, to: aside, overwrite: false, real });
	ctx.finish.push(() => remove(a, aside, real));
}

/**
 * Copies a folder out of the backup next to its place; `put` then sets the current one aside and
 * moves the copy in, so the place is empty for a moment only. False when the backup has no such folder.
 * `at`: where the copy waits until then.
 */
export async function bringFolder(
	ctx: RestoreContext,
	dir: string,
	/** Where it goes when that is not where it was (the path is a link here), or what is copied. */
	{
		to = dir,
		source = dir,
		real
	}: {
		to?: string;
		source?: string;
		/** `to` is where it really is, and somebody else may write there: no link on the way counts. */
		real?: true;
	} = {}
): Promise<{ found: boolean; at: string; put: () => Promise<void> }> {
	const { a, undo, emit, archive, stamp } = ctx;
	const from = `${archive.root}${source}`;
	const fresh = `${to}${RESTORING}${stamp}`;
	await assertNoMounts([to, ...(await realPathsBy(a)([to]))]);
	const found = await exists(a, from);
	if (found) {
		emit(`-- copy ${from}`);
		await undo.add(`remove ${fresh}`, { op: 'remove', path: fresh, real });
		await a.call(
			'fs.transfer',
			{ from, to: fresh, move: false, real },
			{ timeoutMs: UNLIMITED_MS }
		);
		// what the copy is: only this folder goes when the restore is taken back
		await undo.pin(`remove ${fresh}`, { id: await idOf(a, fresh) });
		await wholeSqlite(ctx, archive.root, dir, fresh);
	}
	return {
		found,
		at: fresh,
		put: async () => {
			if (await exists(a, to)) await setAside(ctx, to, real);
			// the copy keeps what it is when it moves in: the old folder, back in its place, never goes
			const id = found ? await idOf(a, fresh) : undefined;
			await undo.add(`remove ${to}`, { op: 'remove', path: to, real, ...(id ? { id } : {}) });
			if (found) await a.call('fs.rename', { from: fresh, to, overwrite: false, real });
		}
	};
}
