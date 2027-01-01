// Root at work in a folder that somebody else may write to: the folder of a hosted app, what it
// uploads, a disk mounted for it. A path names whatever is there at the moment it is used, and
// whoever owns the folder decides what that is. Between a check and the step that relies on it a
// name can be swapped for a link, and root's write, chown or chmod then lands on a file of the
// system. So such work goes through open handles: a folder is opened once, and what is in it is
// reached below that handle (`/proc/self/fd/<n>/<name>`) with the last name always taken as itself,
// never followed. Audit 2026-12-23: saving a file, recursive modes, copies and putting databases
// back still went by path.
import { errMessage } from '../../src/lib/shared/error-message.ts';
import { chmodSync, closeSync, constants, fstatSync, openSync, readdirSync } from 'node:fs';
import { lstat, mkdir, open, readlink, type FileHandle } from 'node:fs/promises';
import { relative } from 'node:path';
import { exec } from './exec.ts';
import { fsError } from './fs-error.ts';
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';
import { UNLIMITED_MS } from '../../src/lib/shared/agent/protocol.ts';

const { O_RDONLY, O_WRONLY, O_CREAT, O_EXCL, O_DIRECTORY, O_NOFOLLOW } = constants;
/** Linux `O_PATH`: the entry itself is opened, whatever it is, without reading it. */
export const O_PATH = 0o10000000;

const codeOf = (e: unknown): string => (e as NodeJS.ErrnoException).code ?? '';

/** The name of one entry: nothing that leads out of the folder it is looked up in. */
function plain(name: string): string {
	if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\0'))
		throw new Error(`${JSON.stringify(name)}: not the name of one entry`);
	return name;
}

/** What an open handle holds, as a path; with `name` the entry of that name in the held folder. */
export const held = (h: { fd: number }, name?: string): string =>
	name === undefined ? `/proc/self/fd/${h.fd}` : `/proc/self/fd/${h.fd}/${plain(name)}`;

/** Opens the folder at `path` to work in it by handle. The path is looked up once, here. */
export const pinDir = (path: string): Promise<FileHandle> => open(path, O_RDONLY | O_DIRECTORY);

/** The folder of that name in a held folder, itself: a link there is refused. */
export const pinIn = (dir: { fd: number }, name: string): Promise<FileHandle> =>
	open(held(dir, name), O_RDONLY | O_DIRECTORY | O_NOFOLLOW);

/**
 * Opens the folder `rel` below `root` with every folder on the way taken as itself: null when one
 * of them is a link or no folder. `root` is looked up as written (it may be a link the
 * administrator made, the folder of all apps on another disk).
 */
export async function pinBelow(root: string, rel: string): Promise<FileHandle | null> {
	let dir = await pinDir(root).catch(() => null);
	for (const part of rel.split('/').filter((p) => p && p !== '.')) {
		if (!dir) return null;
		const next = await pinIn(dir, part).catch(() => null);
		await dir.close();
		dir = next;
	}
	return dir;
}

/** The folder `path` below `root`, with no link on the way: an app writes to the folders there. */
export async function pinOwn(root: string, path: string): Promise<FileHandle> {
	const rel = relative(root, path);
	const dir = rel.startsWith('..') ? null : await pinBelow(root, rel);
	if (dir) return dir;
	// a folder that is gone has nothing to delete in it; a link there is refused
	await lstat(path).catch((e) => {
		throw fsError(e, path);
	});
	throw new AgentError('forbidden', `${path}: a link stands in the way`);
}

/**
 * Refuses a held folder that is not at `path` itself: a folder on the way was a link, or is one since
 * somebody looked. Asked of the handle, so what is judged is what is worked in.
 */
export async function assertItself(dir: { fd: number }, path: string): Promise<void> {
	if ((await readlink(held(dir))) !== path)
		throw new AgentError('forbidden', `${path}: a folder on the way is a link`);
}

/** A new file of that name in a held folder; fails when anything has that name, a link included. */
export const createIn = (dir: { fd: number }, name: string, mode: number): Promise<FileHandle> =>
	open(held(dir, name), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, mode);

/** What a file system without modes of its own answers: a network disk, FAT. */
const NO_MODES = ['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EINVAL', 'ENOSYS'];
/**
 * The mode asked for, whole. What is made gets it less the bits of the process's umask (a file others
 * of the group wrote became one they could only read), and a change of owner takes more away. To be
 * called last, after the owner. A disk that keeps no modes keeps none.
 */
export async function giveMode(file: FileHandle, mode: number): Promise<void> {
	if ((Number((await file.stat()).mode) & 0o7777) === mode) return;
	await file.chmod(mode).catch((e: unknown) => {
		if (!NO_MODES.includes(codeOf(e))) throw e;
	});
}

/**
 * A new folder of that name in a held folder, opened. It is closed to everyone but its maker until
 * it is handed over.
 */
export async function makeDirIn(dir: { fd: number }, name: string): Promise<FileHandle> {
	await mkdir(held(dir, name), { mode: 0o700 });
	return pinIn(dir, name);
}

/**
 * What the name in a held folder is itself, opened without reading it. The path of that handle
 * (`held`) changes the entry and nothing else: its owner, its mode, its times. A link is opened as
 * the link: ask `stat()` before changing what has no mode of its own.
 */
export const entryIn = (dir: { fd: number }, name: string): Promise<FileHandle> =>
	open(held(dir, name), O_PATH | O_NOFOLLOW);

/**
 * The file at `path` for reading, only when it is the regular file that was seen before (`seen`,
 * from an `lstat`): a link put there meanwhile is not followed, and another file under the same name
 * (a folder on the way swapped for a link) is not read. Null otherwise.
 */
export async function openSeen(
	path: string,
	seen: { dev: number; ino: number }
): Promise<FileHandle | null> {
	const file = await open(path, O_RDONLY | O_NOFOLLOW).catch((e: unknown) => {
		if (codeOf(e) === 'ELOOP' || codeOf(e) === 'ENOENT') return null;
		throw e;
	});
	if (!file) return null;
	const st = await file.stat();
	if (st.isFile() && st.dev === seen.dev && st.ino === seen.ino) return file;
	await file.close();
	return null;
}

/**
 * Removes the entry of that name from a held folder, with all it holds. `rm` goes through the tree by
 * handle and follows no link, at the top neither; what is mounted inside stays. Node's own recursive
 * removal looks at an entry and then lists it by name: a folder swapped for a link in between takes
 * the removal to the link's end.
 */
export const removeIn = (
	dir: { fd: number },
	name: string,
	opts: { worker?: true; signal?: AbortSignal } = {}
): Promise<unknown> =>
	exec(
		'rm',
		['-rf', '--one-file-system', '--', `/proc/${process.pid}/fd/${dir.fd}/${plain(name)}`],
		{ timeoutMs: UNLIMITED_MS, ...opts }
	);

/** How many entries pass before the walk lets other work of the process in. */
const BREATH = 2000;

export type TreeResult = { changed: number; failed: number; firstError: string | null };

/**
 * Gives the folder at `root` and everything in it the mode, as `chmod -R <number>` does (a folder
 * keeps its set-user-ID and set-group-ID bits), without ever leaving the tree: each entry is opened
 * as itself and changed through that handle. `chmod -R` checks an entry and changes it by name in
 * two steps; a file swapped for a link in between took the mode to the link's end. A link is left
 * alone, at the top too (false). Entries that vanish meanwhile are passed; others that cannot be
 * changed are counted and the rest goes on. Made for a worker process: it works without waiting.
 */
export async function chmodTree(
	root: string,
	mode: number,
	signal?: AbortSignal
): Promise<TreeResult | false> {
	const result: TreeResult = { changed: 0, failed: 0, firstError: null };
	let seen = 0;
	const visit = async (fd: number, name: string): Promise<void> => {
		const st = fstatSync(fd);
		if (st.isSymbolicLink()) return;
		const self = `/proc/self/fd/${fd}`;
		try {
			chmodSync(self, st.isDirectory() ? mode | (st.mode & 0o6000) : mode);
			result.changed++;
		} catch (e) {
			result.failed++;
			result.firstError ??= `${name}: ${errMessage(e)}`;
		}
		if (++seen % BREATH === 0) {
			await new Promise((r) => setImmediate(r));
			signal?.throwIfAborted();
		}
		if (!st.isDirectory()) return;
		let entries;
		try {
			// names as bytes: one that is no UTF-8 must still be found again
			entries = readdirSync(self, { withFileTypes: true, encoding: 'buffer' });
		} catch (e) {
			result.failed++;
			result.firstError ??= `${name}: ${errMessage(e)}`;
			return;
		}
		for (const e of entries) {
			if (e.isSymbolicLink()) continue;
			let child: number;
			try {
				child = openSync(Buffer.concat([Buffer.from(`${self}/`), e.name]), O_PATH | O_NOFOLLOW);
			} catch (err) {
				if (codeOf(err) !== 'ENOENT') {
					result.failed++;
					result.firstError ??= `${name}/${e.name.toString()}: ${errMessage(err)}`;
				}
				continue;
			}
			try {
				await visit(child, `${name}/${e.name.toString()}`);
			} finally {
				closeSync(child);
			}
		}
	};
	const top = openSync(root, O_PATH | O_NOFOLLOW);
	try {
		if (fstatSync(top).isSymbolicLink()) return false;
		await visit(top, root);
	} finally {
		closeSync(top);
	}
	return result;
}

/**
 * The folders of a tree that is being written, held open along the way from its top to where the
 * work is: an entry is reached through the handle of its folder, and that through the handle of the
 * one above, each opened as itself. Whoever swaps a name in the tree for a link meanwhile gets a
 * refusal, not root's hand on the link's end. Only the folders of the current path stay open.
 */
export class HeldTree {
	private readonly open: { rel: string; dir: FileHandle }[] = [];
	constructor(private readonly top: FileHandle) {}

	/** The handle of the folder `rel` below the top ('' is the top itself). */
	async folder(rel: string): Promise<FileHandle> {
		const parts = rel.split('/').filter(Boolean);
		// what is open and not on the way to `rel` is closed
		while (this.open.length) {
			const last = this.open[this.open.length - 1]!;
			if (rel === last.rel || rel.startsWith(`${last.rel}/`)) break;
			await this.open.pop()!.dir.close();
		}
		for (let depth = this.open.length; depth < parts.length; depth++) {
			const above = depth === 0 ? this.top : this.open[depth - 1]!.dir;
			const dir = await pinIn(above, parts[depth]!);
			this.open.push({ rel: parts.slice(0, depth + 1).join('/'), dir });
		}
		return parts.length ? this.open[parts.length - 1]!.dir : this.top;
	}

	/** Closes what is open below the top; the top is its owner's to close. */
	async close(): Promise<void> {
		while (this.open.length)
			await this.open
				.pop()!
				.dir.close()
				.catch(() => undefined);
	}
}
