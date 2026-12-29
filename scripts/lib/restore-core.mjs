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
import { dropUnfinishedWork } from './unfinished-work.mjs';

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

/** Tests watch what was made durable through this; nothing else uses it. */
let syncWatch = null;
export const watchSyncs = (fn) => {
	syncWatch = fn;
};

/** fsync of a file or a directory: a rename or a new entry only lasts once its directory is synced. */
const flush = (path, flags = 'r') => {
	const fd = openSync(path, flags);
	try {
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
	syncWatch?.(path);
};

/** Writes a small file so that it is there, whole, after a power cut: the file, then its directory. */
function writeDurable(path, content) {
	const fd = openSync(path, 'w', 0o600);
	try {
		writeFileSync(fd, content);
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
	syncWatch?.(path);
	flush(dirname(path));
}
/** Removes a file so that it stays removed after a power cut. */
function removeDurable(path) {
	rmSync(path, { force: true });
	flush(dirname(path));
}
/** A new directory, with its entry in the parent synced. */
function mkdirDurable(path, mode) {
	if (existsSync(path)) return;
	mkdirDurable(dirname(path), mode);
	mkdirSync(path, { mode });
	flush(dirname(path));
}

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
	mkdirDurable(to);
	const names = new Set(readdirSync(from));
	for (const name of names) {
		const src = join(from, name);
		const dest = join(to, name);
		if (statSync(src).isDirectory()) copyTree(src, dest, exact);
		else swapIn(src, dest);
	}
	if (exact) {
		for (const name of readdirSync(to))
			if (!names.has(name)) rmSync(join(to, name), { recursive: true, force: true });
		flush(to);
	}
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Writes everything of a WAL database into the file itself, so the file alone is the database. The
 * result is checked: `busy` 0 and every frame of the log checkpointed (a TRUNCATE that succeeded
 * leaves an empty log: 0 and 0). A reader or writer still at it gets a few short retries; then the
 * copy is refused rather than made from a file that misses the last writes.
 */
export function checkpoint(Database, db, { tries = 5, waitMs = 500, timeoutMs = 10_000 } = {}) {
	const d = new Database(db, { timeout: timeoutMs });
	try {
		let last;
		for (let n = 1; n <= tries; n++) {
			last = d.pragma('wal_checkpoint(TRUNCATE)')[0] ?? { busy: 1, log: -1, checkpointed: -1 };
			if (last.busy === 0 && last.log === last.checkpointed) return last;
			if (n < tries) sleep(waitMs);
		}
		throw new Error(
			`the database could not be checkpointed (busy ${last.busy}, log ${last.log}, checkpointed ${last.checkpointed}): something still uses ${db}`
		);
	} finally {
		d.close();
	}
}

const SIDECARS = ['-wal', '-shm'];
/** Damage in the file itself: waiting or trying again does not help. */
const isBroken = (e) => /^SQLITE_(CORRUPT|NOTADB)/.test(e?.code ?? '');

/**
 * Puts the database aside. A damaged one cannot be checkpointed: it is kept as it is, with its log,
 * so that what is still readable is not lost; it must not stand in the way of a good copy.
 */
function saveDatabase(deps, to) {
	if (!existsSync(deps.db)) return;
	const files = ['', ...SIDECARS].filter((s) => existsSync(deps.db + s));
	// before anything opens it: closing a damaged database throws its log away
	for (const s of files) swapIn(deps.db + s, join(to, `panel.db${s}`));
	try {
		checkpoint(deps.Database, deps.db, deps.checkpoint);
	} catch (e) {
		if (!isBroken(e)) throw e;
		deps.note?.(`the database in place is damaged (${e.message}); it is kept as it is in ${to}`);
		return;
	}
	for (const s of SIDECARS) rmSync(join(to, `panel.db${s}`), { force: true });
	swapIn(deps.db, join(to, 'panel.db'));
}

/** Puts a plain database file in place of `db`: the empty sidecars of the old one go first. */
function putDatabase(src, db, owner) {
	for (const s of SIDECARS) rmSync(db + s, { force: true });
	flush(dirname(db));
	swapIn(src, db);
	owner(db);
	// a damaged database was set aside with its log; a whole one has none
	for (const s of SIDECARS)
		if (existsSync(src + s)) {
			swapIn(src + s, db + s);
			owner(db + s);
		}
}

const at = (deps, step) => deps.fault?.(step);

/**
 * Restores `archiveDir`, an unpacked copy of its own that is changed on the way (`panel.db` and, when it is there, `etc/`). deps: `db`, `confDir`, `backupDir`, `Database`
 * (better-sqlite3), `stop()`, `start()`, `healthy()` (resolves true when the panel answers),
 * `owner(path)` (gives the database to the panel user), `now()`, `note(line)`;
 * `fault(step)` for tests.
 */
export async function restorePanel(archiveDir, deps) {
	const marker = join(deps.backupDir, MARKER);
	if (existsSync(marker))
		throw new Error(
			`an earlier restore did not finish (${marker}); run the restore with --undo first`
		);
	const over = dropUnfinishedWork(deps.Database, join(archiveDir, 'panel.db'));
	if (over.length)
		deps.note?.(`work the copy was made in the middle of is left out: ${over.join(', ')}`);
	const stamp = (deps.now?.() ?? new Date()).toISOString().replace(/[-:.]/g, '').slice(0, 15);
	const before = join(deps.backupDir, `before-restore-${stamp}`);
	mkdirDurable(before, 0o700);
	// said in the marker: with no database before the restore, the way back removes the restored one
	const hadDb = existsSync(deps.db);
	deps.stop();
	// 1. the state as it is, aside; nothing changed yet
	try {
		at(deps, 'save');
		saveDatabase(deps, before);
		copyTree(deps.confDir, join(before, 'etc'));
		// the copy is complete on disk before a marker points at it
		flush(before);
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
		writeDurable(marker, JSON.stringify({ before, hadDb, at: new Date().toISOString() }));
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
		// a copy of the database alone: the configuration in place stays
		if (existsSync(join(archiveDir, 'etc'))) copyTree(join(archiveDir, 'etc'), deps.confDir);
		at(deps, 'start');
		deps.start();
		if (!(await deps.healthy())) throw new Error('the panel did not come back healthy');
	} catch (e) {
		if (e instanceof Crash) throw e;
		throw new RestoreFailed(e, await undoRestore(deps));
	}
	// gone for good: a marker back after a power cut would undo a restore that worked
	removeDurable(marker);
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
	const db = join(pending.before, 'panel.db');
	// before: a copy that somebody removed read as "there was no database", and the way
	// back deleted the database that ran. Only a marker that says so means that; with the copy gone
	// nothing is touched.
	if (!existsSync(join(pending.before, 'etc')) || (!existsSync(db) && pending.hadDb !== false))
		throw new Error(
			`the state from before the restore is gone (${pending.before}); nothing was changed. Restore a copy, or remove ${join(deps.backupDir, MARKER)} to keep what runs now`
		);
	deps.stop();
	if (existsSync(db)) putDatabase(db, deps.db, deps.owner);
	else for (const s of ['', '-wal', '-shm']) rmSync(deps.db + s, { force: true });
	copyTree(join(pending.before, 'etc'), deps.confDir, true);
	deps.start();
	const ok = await deps.healthy();
	// kept while the panel does not answer: the way back can be tried again (`--undo`), and doctor
	// keeps saying a restore is unfinished
	if (ok) removeDurable(join(deps.backupDir, MARKER));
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
