// Copies of SQLite files for a backup. A file that is written to while it is read gives a copy that
// may not open; SQLite's own backup gives the database as it was at one moment, its log included.
// Runs in a worker process (worker-process.ts): the copies must not hold up other requests.
import { errMessage } from '../../../src/lib/shared/error-message.ts';
import { noteHalf } from '../half-work.ts';
import { constants } from 'node:fs';
import {
	chmod,
	lchown,
	lstat,
	mkdir,
	open,
	readdir,
	readlink,
	realpath,
	rename,
	rm,
	utimes,
	type FileHandle
} from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { isProtected, looseWay } from '../protected-paths.ts';
import { mountPoints } from '../mounts.ts';
import { backup, DatabaseSync } from 'node:sqlite';
import { defineOp } from './registry.ts';
import { createIn, held, pinBelow } from '../pinned.ts';
import { roomAt } from '../../../src/lib/shared/disk-room.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import type { OpResult } from '../../../src/lib/shared/agent/ops.ts';

const NAME = /\.(db|db3|sqlite|sqlite3|s3db)$/i;
/** Files SQLite keeps beside a database; they mean nothing next to another copy of it. */
const BESIDE = ['-wal', '-shm', '-journal'];
const SKIP = new Set(['.git', '.before-deploy']);
/** What a backup leaves out of an app (MADE_AGAIN in backup-selection.ts), and only there. */
const MADE_AGAIN = new Set(['node_modules', '.cache', '.npm']);
/** Files of these kinds are no databases: they are not opened to find out. */
const OTHER_KIND =
	/\.(?:[cm]?[jt]sx?|json|map|css|html?|md|txt|log|php|py|rb|go|rs|java|vue|svelte|ya?ml|toml|xml|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|mp[34]|mkv|webm|mov|m4[av]|flac|ogg|wav|pdf|zip|gz|xz|zst|bz2|7z|tar|tgz|jar|so|dll|exe)$/i;
const MAGIC = 'SQLite format 3\0';
/** What the copies leave free on the disk. */
const RESERVE = 512 * 1024 * 1024;
const STEP_PAGES = 2000;
type Found = { path: string; bytes: number };
type Scan = { found: Found[]; unread: { path: string; error: string }[] };

async function isDatabase(path: string): Promise<boolean> {
	const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => null);
	if (!file) return false;
	try {
		const head = Buffer.alloc(16);
		await file.read(head, 0, 16, 0);
		return head.toString('latin1') === MAGIC;
	} finally {
		await file.close();
	}
}

/**
 * SQLite files under a folder, or the one `root` is: by name, by the log that lies beside one, and
 * any other file that begins as one does. Of those with a name of their own only the ones whose
 * size a database can have (whole pages of at least 512 bytes) are opened: one in hundreds of the
 * other files. Links are not followed. `unread`: folders nobody could look into.
 */
export async function findDatabases(
	root: string,
	left: (path: string) => boolean,
	signal?: AbortSignal
): Promise<Scan> {
	const out: Found[] = [];
	const unread: Scan['unread'] = [];
	const size = async (p: string) => (await lstat(p).catch(() => null))?.size ?? 0;
	const add = async (path: string) =>
		void out.push({ path, bytes: (await size(path)) + (await size(`${path}-wal`)) });
	const mayBe = async (path: string, names: ReadonlySet<string>): Promise<boolean> => {
		const name = basename(path);
		if (NAME.test(name) || BESIDE.some((s) => names.has(name + s))) return true;
		if (OTHER_KIND.test(name)) return false;
		const bytes = await size(path);
		return bytes > 0 && bytes % 512 === 0;
	};
	const walk = async (dir: string): Promise<void> => {
		signal?.throwIfAborted();
		const entries = await readdir(dir, { withFileTypes: true }).catch(
			(e: NodeJS.ErrnoException) => {
				// removed while it was looked for: nothing to copy
				if (e.code !== 'ENOENT') unread.push({ path: dir, error: errMessage(e) });
				return [];
			}
		);
		const names = new Set(entries.map((e) => e.name));
		for (const e of entries) {
			const path = join(dir, e.name);
			if (left(path)) continue;
			if (e.isDirectory()) {
				if (!SKIP.has(e.name) && !/\.(restoring|before)-/.test(e.name)) await walk(path);
			} else if (e.isFile() && (await mayBe(path, names)) && (await isDatabase(path)))
				await add(path);
		}
	};
	const st = await lstat(root).catch(() => null);
	if (st?.isDirectory()) await walk(root);
	else if (st?.isFile() && (await isDatabase(root))) await add(root);
	return { found: out, unread };
}

const within = (path: string, dir: string) => path === dir || path.startsWith(`${dir}/`);
/** What is left out: everything under `exclude` but the folders in `keep`. */
export const leftOut =
	(exclude: readonly string[], keep: readonly string[]) =>
	(path: string): boolean =>
		exclude.some((dir) => within(path, dir)) &&
		!keep.some((dir) => within(path, dir) || within(dir, path));

/** What an app makes again: in its live release, and the caches beside its releases. */
export const madeAgain =
	(exclude: readonly string[], keep: readonly string[]) =>
	(path: string): boolean =>
		MADE_AGAIN.has(basename(path)) &&
		(keep.some((dir) => within(path, dir)) ||
			exclude.some((dir) => dirname(dir) === dirname(path)));

/** The files this process holds open, by where they really are. */
async function openFiles(): Promise<string[]> {
	const fds = await readdir('/proc/self/fd');
	return Promise.all(fds.map((fd) => readlink(`/proc/self/fd/${fd}`).catch(() => '')));
}

/** The longest a copy in one go may hold the writes of an app whose journal is not WAL. */
export const ONE_GO_MAX_MS = 2000;

/**
 * A copy in one go reads all pages under one read lock. With a write-ahead log the app goes on
 * writing meanwhile; with a rollback journal (`delete`, `truncate`, `persist`) no write can end
 * until the copy has, and the app that writes most is the one that gets here.
 * How long that would be, by the speed the copy in steps had, when it is too long to do; null
 * when the copy in one go may be made.
 */
export function holdsWrites(
	journal: string,
	pages: number,
	pagesCopied: number,
	elapsedMs: number
): number | null {
	if (journal.toLowerCase() === 'wal') return null;
	// nothing measured: a file that small is copied in no time
	if (pagesCopied <= 0 || elapsedMs <= 0) return null;
	const ms = (pages / pagesCopied) * elapsedMs;
	return ms > ONE_GO_MAX_MS ? ms : null;
}

/** One whole copy at `to`, with the owner, mode and times of the original. */
export async function copyDatabase(from: string, to: string, signal?: AbortSignal): Promise<void> {
	const st = await lstat(from);
	const real = join(await realpath(dirname(from)), from.slice(dirname(from).length + 1));
	if (real !== from || !st.isFile()) throw new Error('reached through a link');
	await mkdir(dirname(to), { recursive: true, mode: 0o700 });
	const db = new DatabaseSync(from, { readOnly: true, timeout: 15_000 });
	try {
		// the folder belongs to a hosted app: a link put there meanwhile must not lead elsewhere
		if (!(await openFiles()).includes(from)) throw new Error('replaced while it was opened');
		let stepsDone = 0;
		const copy = async (rate: number, steps: number) => {
			let left = steps;
			await backup(db, to, {
				rate,
				progress: () => {
					signal?.throwIfAborted();
					stepsDone++;
					if (--left < 0) throw new Error('RESTARTED');
				}
			});
		};
		const pages = Number(
			(db.prepare('PRAGMA page_count').get() as { page_count?: number } | undefined)?.page_count ??
				0
		);
		const journal = String(
			(db.prepare('PRAGMA journal_mode').get() as { journal_mode?: string } | undefined)
				?.journal_mode ?? ''
		);
		// in steps the app can write in between, which starts the copy over: after a few rounds it is
		// taken in one go
		const steps = Math.ceil(pages / STEP_PAGES) + 1;
		const began = performance.now();
		await copy(STEP_PAGES, steps * 3).catch(async (e: unknown) => {
			if (!(e instanceof Error && e.message === 'RESTARTED')) throw e;
			await rm(to, { force: true });
			const held = holdsWrites(journal, pages, stepsDone * STEP_PAGES, performance.now() - began);
			if (held !== null)
				throw new Error(
					`written to without a pause, and its journal is "${journal}", not WAL: a whole copy would hold its writes for about ${Math.ceil(held / 1000)} s. Switch the database to WAL (PRAGMA journal_mode=WAL)`
				);
			await copy(Math.max(pages * 2, 1_000_000), 1000);
		});
	} catch (e) {
		await rm(to, { force: true });
		throw e;
	} finally {
		db.close();
	}
	for (const s of BESIDE) await rm(to + s, { force: true });
	await lchown(to, st.uid, st.gid).catch(() => undefined);
	await chmod(to, st.mode & 0o777);
	await utimes(to, st.atime, st.mtime);
}

/**
 * The one kind of folder `sqlite.copies` may empty: the panel's own `…/backup/sqlite`, itself a
 * folder and nothing the server needs. The folder was removed with everything in it wherever the
 * request pointed, with none of the checks of `fs.delete`.
 */
export async function assertCopiesTarget(target: string): Promise<void> {
	const p = resolve(target);
	const refuse = (why: string) => new AgentError('forbidden', `${target}: ${why}`);
	if (p !== target || !p.endsWith('/backup/sqlite') || p.split('/').length < 5)
		throw refuse('not a folder for copies of databases');
	if (isProtected(p) || isProtected(dirname(p))) throw refuse('protected path');
	const st = await lstat(p).catch(() => null);
	if (st && !st.isDirectory()) throw refuse('not a folder');
	if ((await mountPoints()).some((m) => m === p || m.startsWith(`${p}/`)))
		throw refuse('a disk is mounted there');
}

defineOp('sqlite.copies', async ({ roots, exclude, keep, target }, ctx) => {
	await assertCopiesTarget(target);
	await rm(target, { recursive: true, force: true });
	const found = new Map<string, Found & { real: string }>();
	const files: OpResult<'sqlite.copies'>['files'] = [];
	const again = madeAgain(exclude, keep);
	for (const root of roots) {
		// the folder of all apps may itself be a link to another disk
		// (one somebody else may lead elsewhere is taken as it is: a link then holds nothing)
		const real = (await looseWay(root)) ? root : await realpath(root).catch(() => root);
		const named = (path: string) => join(root, relative(real, path));
		const left = leftOut([...exclude, target], keep);
		const scan = await findDatabases(real, (p) => left(named(p)) || again(named(p)), ctx.signal);
		for (const f of scan.found)
			found.set(named(f.path), { path: named(f.path), bytes: f.bytes, real: f.path });
		// what may be in there is copied as it is found, and nobody would hear of it
		for (const u of scan.unread)
			files.push({ path: named(u.path), bytes: 0, error: `could not be looked into: ${u.error}` });
	}
	if (found.size === 0) return { files };
	await mkdir(target, { recursive: true, mode: 0o700 });
	for (const { real, ...f } of found.values()) {
		const space = await roomAt(target);
		try {
			if (space && space.free - f.bytes < RESERVE) throw new Error('not enough free space');
			await copyDatabase(real, join(target, f.path), ctx.signal);
			files.push(f);
		} catch (e) {
			if (ctx.signal.aborted) throw new AgentError('cancelled', 'sqlite.copies cancelled');
			files.push({ ...f, error: errMessage(e) });
		}
	}
	return { files };
});

type Reads = Pick<FileHandle, 'read'>;
type Writes = Pick<FileHandle, 'write'>;
/**
 * Copies all of `source` into `out` and returns the bytes written. A write may take fewer bytes
 * than it was given without failing (a disk close to full): what is left of the block is written
 * again until it is in. Audit 2026-12-23: the rest was passed over, and a database put back that
 * way was short and damaged while the work said it went well.
 */
export async function copyWhole(source: Reads, out: Writes): Promise<number> {
	const block = Buffer.alloc(1024 * 1024);
	let total = 0;
	for (;;) {
		const { bytesRead } = await source.read(block, 0, block.length);
		if (bytesRead === 0) return total;
		for (let at = 0; at < bytesRead;) {
			const { bytesWritten } = await out.write(block, at, bytesRead - at);
			if (bytesWritten <= 0) throw new Error('the disk took no more of the file');
			at += bytesWritten;
		}
		total += bytesRead;
	}
}

defineOp('sqlite.putBack', async ({ from, to }) => {
	const files: string[] = [];
	// what was left as the backup's files hold it (read while somebody wrote): said, with why
	const skipped: { path: string; reason: string }[] = [];
	if (!(await lstat(from).catch(() => null))?.isDirectory()) return { files, skipped };
	for (const e of await readdir(from, { recursive: true, withFileTypes: true })) {
		if (!e.isFile()) continue;
		const copy = join(e.parentPath, e.name);
		const rel = relative(from, copy);
		const path = join(to, rel);
		// The folder of the database, with every folder on the way to it taken as itself, held open:
		// all that follows happens in it through that handle. Audit 2026-12-23: the folders were
		// looked at first and the file was then written and renamed by path; the folder is the app's,
		// and a link put in place of one of them in between took root's write somewhere else.
		const dir = await pinBelow(to, dirname(rel));
		if (!dir) {
			skipped.push({ path, reason: 'its folder is not there, or is not a plain folder' });
			continue;
		}
		try {
			const live = await lstat(held(dir, e.name)).catch(() => null);
			if (live && !live.isFile()) {
				skipped.push({ path, reason: 'something that is not a plain file is in its place' });
				continue;
			}
			// beside it first: the place may be on another disk than the copy
			const fresh = `${e.name}.atc-new`;
			await rm(held(dir, fresh), { force: true });
			const source = await open(copy, constants.O_RDONLY | constants.O_NOFOLLOW);
			let out: FileHandle | null = null;
			let whole = false;
			let noted: () => Promise<void> = () => Promise.resolve();
			try {
				const st = await source.stat();
				out = await createIn(dir, fresh, 0o600);
				noted = await noteHalf(join(dirname(path), fresh), 'database put back');
				const written = await copyWhole(source, out);
				// what goes into the place of the database is as long as the copy it was made from
				if (written !== st.size || (await out.stat()).size !== st.size)
					throw new AgentError(
						'exec_failed',
						`${path}: ${written} of ${st.size} bytes were written; the database was left as it is`
					);
				// the owner the rest of the folder was restored with; set on the open file, not by its
				// name: the folder is the app's, and a link put under that name would be followed
				const like = live ?? st;
				await out.chown(like.uid, like.gid).catch((err: unknown) => {
					// a database left to root is one its app cannot open: only a file system that has
					// no owners at all is let through
					if (!noOwners(err)) throw err;
				});
				await out.chmod(like.mode & 0o777);
				await out.sync();
				whole = true;
			} finally {
				await source.close();
				await out?.close();
				// half a copy beside the database is of no use to anybody
				if (!whole) await rm(held(dir, fresh), { force: true }).then(noted, () => undefined);
			}
			// the old log belongs to the old file: with the copy it would damage it
			for (const s of BESIDE) await rm(held(dir, e.name + s), { force: true });
			await rename(held(dir, fresh), held(dir, e.name));
			await noted();
			files.push(path);
		} finally {
			await dir.close();
		}
	}
	return { files, skipped };
});

/** A file system that keeps no owners (FAT, some network mounts) refuses `chown` with these. */
export const noOwners = (err: unknown): boolean =>
	['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EINVAL', 'ENOSYS'].includes(
		(err as NodeJS.ErrnoException | null)?.code ?? ''
	);
