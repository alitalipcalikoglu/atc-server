// Restoring the panel's own backup (database + /etc/atc-server) so that every moment leaves a whole
// state behind: the old one or the new one, never a mix and never nothing.
//
//   1. The panel stops; the old database is checkpointed and copied aside with the configuration
//      (`before-restore-<stamp>` in the backup directory). Nothing has changed yet: a failure here
//      starts the panel again as it was.
//   2. A marker names that copy. From here a failure (disk full, the panel not coming back with the
//      restored configuration) puts the copy back and starts the panel again; a crash or power loss
//      leaves the marker, and `restore --undo` finishes the way back.
//   3. Every file is written beside its target, flushed and renamed over it: a file is old or new.
//   4. The panel must answer healthy; then the marker goes. The last three copies are kept.
import {
	chownSync,
	closeSync,
	copyFileSync,
	existsSync,
	fsyncSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { dirname, join } from 'node:path';

export const MARKER = 'restore-pending.json';
const KEEP_COPIES = 3;

/** A test stands for a crash with this: nothing after it runs, like a process that died. */
export class Crash extends Error {}

/** The restore failed; `undone` tells whether the state before it is back and answering. */
export class RestoreFailed extends Error {
	constructor(cause, undone) {
		super(
			`${cause instanceof Error ? cause.message : String(cause)}; ${
				undone ? 'the state before the restore is back' : 'the way back did not finish'
			}`,
			{ cause }
		);
		this.undone = undone;
	}
}

const flush = (path, flags = 'r') => {
	const fd = openSync(path, flags);
	try {
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
};

/**
 * Copies `src` over `dest` through a file beside it: `dest` is the old or the new file, whole. The
 * permissions come with the copy; the owner is set as `src`'s when running as root.
 */
export function swapIn(src, dest) {
	const tmp = `${dest}.restore-tmp`;
	copyFileSync(src, tmp);
	const st = statSync(src);
	if (process.getuid?.() === 0) chownSync(tmp, st.uid, st.gid);
	flush(tmp);
	renameSync(tmp, dest);
	flush(dirname(dest));
}

/** Copies every file of `from` into `to` the same way; with `exact`, files only `to` has go. */
function copyTree(from, to, exact = false) {
	mkdirSync(to, { recursive: true });
	const names = new Set(readdirSync(from));
	for (const name of names) {
		const src = join(from, name);
		const dest = join(to, name);
		if (statSync(src).isDirectory()) copyTree(src, dest, exact);
		else swapIn(src, dest);
	}
	if (exact)
		for (const name of readdirSync(to))
			if (!names.has(name)) rmSync(join(to, name), { recursive: true, force: true });
}

/** Writes everything of a WAL database into the file itself, so the file alone is the database. */
function checkpoint(Database, db) {
	const d = new Database(db, { timeout: 10_000 });
	try {
		d.pragma('wal_checkpoint(TRUNCATE)');
	} finally {
		d.close();
	}
}

/** Puts a plain database file in place of `db`: the empty sidecars of the old one go first. */
function putDatabase(src, db, owner) {
	for (const s of ['-wal', '-shm']) rmSync(db + s, { force: true });
	swapIn(src, db);
	owner(db);
}

const at = (deps, step) => deps.fault?.(step);

/**
 * Restores `archiveDir` (`panel.db` + `etc/`). deps: `db`, `confDir`, `backupDir`, `Database`
 * (better-sqlite3), `stop()`, `start()`, `healthy()` (resolves true when the panel answers),
 * `owner(path)` (gives the database to the panel user), `now()`; `fault(step)` for tests.
 */
export async function restorePanel(archiveDir, deps) {
	const marker = join(deps.backupDir, MARKER);
	if (existsSync(marker))
		throw new Error(
			`an earlier restore did not finish (${marker}); run the restore with --undo first`
		);
	const stamp = (deps.now?.() ?? new Date()).toISOString().replace(/[-:.]/g, '').slice(0, 15);
	const before = join(deps.backupDir, `before-restore-${stamp}`);
	mkdirSync(before, { recursive: true, mode: 0o700 });
	deps.stop();
	// 1. the state as it is, aside; nothing changed yet
	try {
		at(deps, 'save');
		if (existsSync(deps.db)) {
			checkpoint(deps.Database, deps.db);
			swapIn(deps.db, join(before, 'panel.db'));
		}
		copyTree(deps.confDir, join(before, 'etc'));
	} catch (e) {
		if (e instanceof Crash) throw e;
		rmSync(before, { recursive: true, force: true });
		deps.start();
		throw new RestoreFailed(e, true);
	}
	// 2. from here a failure goes back to that copy. A marker that cannot be written (the disk is
	// full) means nothing changed yet: the panel starts again as it was
	try {
		at(deps, 'marker');
		writeFileSync(marker, JSON.stringify({ before, at: new Date().toISOString() }), {
			mode: 0o600
		});
		flush(deps.backupDir);
	} catch (e) {
		if (e instanceof Crash) throw e;
		rmSync(marker, { force: true });
		rmSync(before, { recursive: true, force: true });
		deps.start();
		throw new RestoreFailed(e, true);
	}
	try {
		at(deps, 'database');
		putDatabase(join(archiveDir, 'panel.db'), deps.db, deps.owner);
		at(deps, 'config');
		copyTree(join(archiveDir, 'etc'), deps.confDir);
		at(deps, 'start');
		deps.start();
		if (!(await deps.healthy())) throw new Error('the panel did not come back healthy');
	} catch (e) {
		if (e instanceof Crash) throw e;
		throw new RestoreFailed(e, await undoRestore(deps));
	}
	rmSync(marker, { force: true });
	pruneCopies(deps.backupDir);
	return { before };
}

/** A restore that did not finish (the marker is there): its copy goes back. */
export const pendingRestore = (backupDir) => {
	const marker = join(backupDir, MARKER);
	return existsSync(marker) ? JSON.parse(readFileSync(marker, 'utf8')) : null;
};

/**
 * Puts the state from before the unfinished restore back and starts the panel; true when it answers
 * (the marker goes then, and only then). Nothing to do (no marker): true.
 */
export async function undoRestore(deps) {
	const pending = pendingRestore(deps.backupDir);
	if (!pending) return true;
	deps.stop();
	const db = join(pending.before, 'panel.db');
	if (existsSync(db)) putDatabase(db, deps.db, deps.owner);
	else for (const s of ['', '-wal', '-shm']) rmSync(deps.db + s, { force: true });
	copyTree(join(pending.before, 'etc'), deps.confDir, true);
	deps.start();
	const ok = await deps.healthy();
	// kept while the panel does not answer: the way back can be tried again (`--undo`), and doctor
	// keeps saying a restore is unfinished
	if (ok) rmSync(join(deps.backupDir, MARKER), { force: true });
	return ok;
}

function pruneCopies(backupDir) {
	const copies = readdirSync(backupDir)
		.filter((f) => f.startsWith('before-restore-'))
		.sort()
		.reverse()
		.slice(KEEP_COPIES);
	for (const f of copies) rmSync(join(backupDir, f), { recursive: true, force: true });
}
