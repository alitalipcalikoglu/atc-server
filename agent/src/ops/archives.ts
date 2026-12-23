// Archives: what is read from one before it is opened, the opening itself, and packing.
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import {
	lstat,
	mkdir,
	open,
	readdir,
	readFile,
	rename,
	rm,
	stat,
	unlink,
	utimes,
	writeFile,
	type FileHandle
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { defineOp, type OpContext } from './registry.ts';
import { fsError } from './fs.ts';
import { copyInto } from './transfer.ts';
import { exec } from '../exec.ts';
import { held, makeDirIn, pinDir, removeIn } from '../pinned.ts';
import { workerState } from '../worker.ts';
import { AgentError, UNLIMITED_MS } from '../../../src/lib/shared/agent/protocol.ts';

export type ArchiveKind = 'zip' | 'tar';
export function archiveKind(name: string): ArchiveKind {
	if (/\.zip$/i.test(name)) return 'zip';
	if (/\.(tar|tar\.gz|tgz|tar\.bz2|tbz2|tar\.xz|txz|tar\.zst)$/i.test(name)) return 'tar';
	throw new AgentError('bad_request', `${name}: unsupported archive type`);
}
/** Rejects absolute entries, parent traversal and entries that would escape dest. */
export function checkEntries(names: string[]): void {
	for (const n of names) {
		if (
			n.startsWith('/') ||
			n.includes('\0') ||
			/(^|\/)\.\.(\/|$)/.test(n) ||
			/^[A-Za-z]:[\\/]/.test(n)
		)
			throw new AgentError('forbidden', `archive entry escapes the destination: ${n}`);
	}
}
export function expansionCap(archiveSize: number): number {
	return Math.max(2 * 1024 ** 3, 100 * archiveSize);
}
/** `unzip -l` prints "  size  date time  name"; the last line is the total. */
export function parseUnzipList(text: string): { names: string[]; bytes: number } {
	const names: string[] = [];
	let bytes = 0;
	for (const line of text.split('\n')) {
		const m = /^\s*(\d+)\s+\S+\s+\S+\s+(.+)$/.exec(line);
		if (m && m[2] && !/^-+$/.test(m[2])) {
			names.push(m[2]);
			bytes += Number(m[1]);
		}
	}
	return { names, bytes };
}
export function parseTarList(text: string): { names: string[]; bytes: number } {
	// tar -tvf: "-rw-r--r-- user/group size date time name"
	const names: string[] = [];
	let bytes = 0;
	for (const line of text.split('\n')) {
		const m = /^\S+\s+\S+\s+(\d+)\s+\S+\s+\S+\s+(.+?)(?: -> .*)?$/.exec(line);
		if (m && m[2]) {
			names.push(m[2]);
			bytes += Number(m[1]);
		}
	}
	return { names, bytes };
}
/** The names as they come out of an archive: `./a/b` is `a/b`, the folder itself (`./`) none. */
export const memberNames = (names: string[]): string[] =>
	names.map((n) => n.replace(/^(?:\.\/+)+/, '')).filter((n) => n !== '' && n !== '.');
export function topFolder(names: string[]): string | null {
	const tops = new Set(names.map((n) => n.replace(/\/.*$/, '')));
	if (tops.size !== 1) return null;
	const [top] = tops;
	if (!names.some((n) => n.startsWith(`${top}/`) && n.length > top!.length + 1)) return null;
	return names.every((n) => n === top || n === `${top}/` || n.startsWith(`${top}/`)) ? top! : null;
}

const codeOf = (e: unknown): string => (e as NodeJS.ErrnoException).code ?? '';
/** An entry of a held folder by its name as the disk has it: not every name is UTF-8. */
const entry = (dir: { fd: number }, name: Buffer): Buffer =>
	Buffer.concat([Buffer.from(`/proc/self/fd/${dir.fd}/`), name]);
const names = (dir: { fd: number }): Promise<Buffer[]> =>
	readdir(`/proc/self/fd/${dir.fd}`, { encoding: 'buffer' });
/** The folder of that name itself: a link there is refused. */
const folderIn = (dir: { fd: number }, name: Buffer): Promise<FileHandle> =>
	open(entry(dir, name), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);

/**
 * What stands in the way of putting the content of `from` into `into`: a folder of the archive
 * where the destination has a link or a file, a file where it has a folder. Found before anything
 * is moved, so a refusal leaves the destination as it was.
 */
export async function clashes(
	from: { fd: number },
	into: { fd: number },
	where = '',
	found: string[] = []
): Promise<string[]> {
	for (const name of await names(from)) {
		if (found.length >= 20) break;
		const at = `${where}${name.toString()}`;
		const src = await lstat(entry(from, name));
		const dst = await lstat(entry(into, name)).catch(() => null);
		if (!dst) continue;
		if (src.isDirectory() && dst.isSymbolicLink())
			found.push(`${at}: a link in the destination, a folder in the archive`);
		else if (src.isDirectory() && !dst.isDirectory())
			found.push(`${at}: a file in the destination, a folder in the archive`);
		else if (!src.isDirectory() && dst.isDirectory())
			found.push(`${at}: a folder in the destination, a file in the archive`);
		else if (src.isDirectory()) {
			const [a, b] = [await folderIn(from, name), await folderIn(into, name).catch(() => null)];
			try {
				if (b) await clashes(a, b, `${at}/`, found);
				else found.push(`${at}: changed while it was looked at`);
			} finally {
				await a.close();
				await b?.close();
			}
		}
	}
	return found;
}

/**
 * Moves the content of the held folder `from` into the held folder `into`. A new name is moved as
 * a whole; a file takes the place of the file or the link that has its name (the name is replaced,
 * what a link points at is not touched); a folder that exists is gone into, itself and never through
 * a link. `dest` is for messages and for the copy onto another disk mounted below the destination.
 */
export async function placeInto(
	from: { fd: number },
	into: FileHandle,
	dest: string,
	signal?: AbortSignal
): Promise<void> {
	for (const name of await names(from)) {
		signal?.throwIfAborted();
		const at = `${dest}/${name.toString()}`;
		const src = await lstat(entry(from, name));
		const dst = await lstat(entry(into, name)).catch(() => null);
		if (src.isDirectory() && dst) {
			const a = await folderIn(from, name);
			try {
				// a link put there since the check is refused here, not followed
				const b = await folderIn(into, name).catch(() => {
					throw new AgentError('conflict', `${at}: not a folder of the destination itself`);
				});
				try {
					await placeInto(a, b, at, signal);
				} finally {
					await b.close();
				}
			} finally {
				await a.close();
			}
			continue;
		}
		try {
			await rename(entry(from, name), entry(into, name));
		} catch (e) {
			if (codeOf(e) !== 'EXDEV') throw fsError(e, at);
			// another disk is mounted below the destination: what cannot be moved there is copied
			if (dst)
				await unlink(entry(into, name)).catch((err: unknown) => Promise.reject(fsError(err, at)));
			await copyInto(`/proc/self/fd/${from.fd}/${name.toString()}`, at, into, {
				move: false,
				signal
			});
		}
	}
}

/**
 * Where the folders of the work are written down while an archive is opened: an agent that ends in
 * the middle leaves one in the destination that nobody but root can remove.
 */
const extractNotes = () => process.env.ATC_EXTRACT_NOTES ?? '/var/cache/atc-server/extracts';
const STAGING = /^\.atc-extract-[0-9a-f]{12}$/;
const opening = new Set<string>();

/** Removes what an earlier agent left of archives it was opening. */
export async function sweepExtracts(): Promise<number> {
	// its programs may still write there: they are ended first (worker-process.ts)
	if (workerState() === 'waiting') return 0;
	let swept = 0;
	for (const name of await readdir(extractNotes()).catch(() => [] as string[])) {
		if (opening.has(name)) continue;
		const note = join(extractNotes(), name);
		const dest = await readFile(note, 'utf8').catch(() => '');
		const into =
			STAGING.test(name) && dest.startsWith('/') ? await pinDir(dest).catch(() => null) : null;
		try {
			const st = into && (await lstat(held(into, name)).catch(() => null));
			// only what the work makes: a folder of this agent's account that nobody else enters
			if (
				into &&
				st?.isDirectory() &&
				st.uid === process.getuid?.() &&
				(st.mode & 0o777) === 0o700
			) {
				await removeIn(into, name);
				swept++;
			}
		} catch {
			continue;
		} finally {
			await into?.close();
		}
		await rm(note, { force: true });
	}
	return swept;
}
setInterval(() => void sweepExtracts().catch(() => undefined), 10 * 60_000).unref();

/**
 * audit 2026-12-23: the archive was opened by root straight into the destination. Where that is a
 * folder somebody else writes to (an app's), a link waiting there under a name of the archive took
 * root's files to its end, `data -> /etc` and `data/x` in the archive. It is now opened in a new
 * folder inside the destination that only root enters, where nothing waits, and its content is put
 * in place from there by handle (`placeInto`): a folder of the archive never goes through a link.
 */
defineOp('fs.extract', async ({ archive, dest, stripTop }, ctx: OpContext) => {
	const kind = archiveKind(archive);
	const st = await stat(archive).catch((e) => {
		throw fsError(e, archive);
	});
	const listing =
		kind === 'zip'
			? parseUnzipList(
					(
						await exec('unzip', ['-l', '--', archive], {
							timeoutMs: UNLIMITED_MS,
							worker: true,
							signal: ctx.signal,
							maxOutputBytes: 64 * 1024 * 1024
						})
					).stdout
				)
			: parseTarList(
					(
						await exec('tar', ['-tvf', archive], {
							timeoutMs: UNLIMITED_MS,
							worker: true,
							signal: ctx.signal,
							maxOutputBytes: 64 * 1024 * 1024
						})
					).stdout
				);
	checkEntries(listing.names);
	const cap = expansionCap(st.size);
	if (listing.bytes > cap)
		throw new AgentError(
			'forbidden',
			`archive would expand to ${listing.bytes} bytes, above the cap of ${cap}`
		);
	const top = stripTop ? topFolder(memberNames(listing.names)) : null;
	await mkdir(dest, { recursive: true });
	// the destination is looked up once, as it was written; below it nothing is followed
	const into = await pinDir(dest).catch((e: unknown) => {
		throw fsError(e, dest);
	});
	const staging = `.atc-extract-${randomBytes(6).toString('hex')}`;
	let closed: FileHandle | null = null;
	let room: FileHandle | null = null;
	opening.add(staging);
	try {
		await mkdir(extractNotes(), { recursive: true, mode: 0o700 });
		await writeFile(join(extractNotes(), staging), dest, { mode: 0o600 });
		// two folders: the archive may give the one it is opened in any mode, the one around it
		// stays root's alone
		closed = await makeDirIn(into, staging);
		room = await makeDirIn(closed, 'x');
		ctx.emit('progress', { entries: 0, total: listing.names.length });
		const at = `/proc/${process.pid}/fd/${room.fd}`;
		const args =
			kind === 'zip'
				? ['-o', '-q', '--', archive, '-d', at]
				: [
						'-xf',
						archive,
						'-C',
						at,
						// as root, tar gives each file the owner and the mode the archive names: somebody
						// else's files, and programs that run as their owner (verified: 4755 came out)
						'--no-same-owner',
						'--no-same-permissions'
					];
		await exec(kind === 'zip' ? 'unzip' : 'tar', args, {
			timeoutMs: UNLIMITED_MS,
			worker: true,
			signal: ctx.signal
		});
		// the single folder at the top is left out: its content is what goes into the destination
		const from = top
			? await folderIn(room, Buffer.from(top)).catch(() => {
					throw new AgentError('forbidden', `${top}: not a folder in the archive`);
				})
			: room;
		try {
			const [clash, ...more] = await clashes(from, into);
			if (clash)
				throw new AgentError(
					'conflict',
					more.length ? `${clash} (and ${more.length} more)` : clash,
					{ clashes: [clash, ...more] }
				);
			await placeInto(from, into, dest, ctx.signal);
		} finally {
			if (from !== room) await from.close();
		}
	} finally {
		await room?.close();
		await closed?.close();
		const removed = await removeIn(into, staging).then(
			() => true,
			() => false
		);
		await into.close();
		// what could not be removed now is tried again later
		if (removed) await rm(join(extractNotes(), staging), { force: true }).catch(() => undefined);
		opening.delete(staging);
	}
	ctx.emit('progress', { entries: listing.names.length, total: listing.names.length });
	return { ok: true as const, entries: listing.names.length, bytes: listing.bytes };
});

defineOp('fs.compress', async ({ paths, archive, format }, ctx: OpContext) => {
	if (await lstat(archive).catch(() => null))
		throw new AgentError('conflict', `${archive}: already exists`);
	const cwd = dirname(paths[0]!);
	const rel = paths.map((p) => {
		if (dirname(p) !== cwd)
			throw new AgentError('bad_request', 'all paths must share one parent directory');
		return basename(p);
	});
	const run = { cwd, timeoutMs: UNLIMITED_MS, worker: true, signal: ctx.signal } as const;
	try {
		if (format === 'zip') await exec('zip', ['-r', '-q', '-y', '--', archive, ...rel], run);
		else await exec('tar', ['-czf', archive, '-C', cwd, '--', ...rel], run);
	} catch (e) {
		// half an archive must not look like a finished one
		await rm(archive, { force: true }).catch(() => undefined);
		throw e;
	}
	const st = await stat(archive);
	await utimes(archive, new Date(), new Date());
	return { ok: true as const, size: st.size };
});
