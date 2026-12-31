// Archives: what is read from one before it is opened, the opening itself, and packing.
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import {
	link,
	lstat,
	mkdir,
	open,
	readdir,
	readFile,
	rename,
	rm,
	unlink,
	writeFile,
	type FileHandle
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { defineOp, type OpContext } from './registry.ts';
import { fsError } from '../fs-error.ts';
import { copyInto } from './transfer.ts';
import { exec, execLines } from '../exec.ts';
import { held, makeDirIn, pinDir, removeIn } from '../pinned.ts';
import { workerState } from '../worker.ts';
import { TAR_CHANGED, zipOf } from '../zip-of-tar.ts';
import { archiveKind, type ArchiveKind } from '../../../src/lib/shared/archive.ts';
import { AgentError, UNLIMITED_MS } from '../../../src/lib/shared/agent/protocol.ts';

/** A name of an archive that would leave the destination: absolute, through `..`, with a drive. */
export const escapes = (name: string): boolean =>
	name.startsWith('/') ||
	name.includes('\0') ||
	/(^|\/)\.\.(\/|$)/.test(name) ||
	/^[A-Za-z]:[\\/]/.test(name);
export function expansionCap(archiveSize: number): number {
	return Math.max(2 * 1024 ** 3, 100 * archiveSize);
}
/** `unzip -l` prints "  size  date time  name"; the last line is the total. */
const ZIP_ENTRY = /^\s*(\d+)\s+\S+\s+\S+\s+(.+)$/;
/** `tar -tvf` prints "-rw-r--r-- user/group size date time name", a link with ` -> its end`. */
/**
 * A file, a folder or a link. Anything else in an archive is refused: a device file that root opens
 * and hands to an app is the disk of the server in its hands.
 */
const TAR_PLAIN = /^[-dlhV]/;
const TAR_ENTRY = /^\S+\s+\S+\s+(\d+)\s+\S+\s+\S+\s+(.+?)(?: -> .*)?$/;

/**
 * What is asked of an archive before it is opened, read from its listing line by line: how many
 * entries, how many bytes once opened, whether a name leaves the destination, and the single folder
 * at the top if everything is inside one. No name is kept.
 *
 * before: the whole listing was collected as one text of up to 64 MiB in the root agent
 * and taken apart there in one go, every name kept in a list that was walked four more times. An
 * archive of some hundred thousand entries came close to the agent's memory limit and held up every
 * other request meanwhile; one with a longer listing could not be opened at all.
 */
export class ArchiveListing {
	entries = 0;
	bytes = 0;
	/** The first name that would leave the destination; reading ends there. */
	escaping: string | null = null;
	/** The first line that is no file, folder or link; reading ends there. */
	strange: string | null = null;
	/** The first part of every name so far: undefined before the first, null when they differ. */
	private top: string | null | undefined;
	private below = false;

	constructor(private readonly kind: ArchiveKind) {}

	/** One line of the listing; false when no more needs to be read. */
	take(line: string): boolean {
		if (this.kind === 'tar' && line && !(TAR_PLAIN.test(line) && TAR_ENTRY.test(line))) {
			this.strange = line.slice(0, 300);
			return false;
		}
		const m = (this.kind === 'zip' ? ZIP_ENTRY : TAR_ENTRY).exec(line);
		const name = m?.[2];
		if (!m || !name || (this.kind === 'zip' && /^-+$/.test(name))) return true;
		if (escapes(name)) {
			this.escaping = name;
			return false;
		}
		this.entries++;
		this.bytes += Number(m[1]);
		// the name as it comes out: `./a/b` is `a/b`, the folder itself (`./`) none
		const member = name.replace(/^(?:\.\/+)+/, '');
		if (member === '' || member === '.') return true;
		const cut = member.indexOf('/');
		const first = cut < 0 ? member : member.slice(0, cut);
		if (this.top === undefined) this.top = first;
		else if (this.top !== first) this.top = null;
		if (cut >= 0 && member.length > cut + 1) this.below = true;
		return true;
	}

	/** The one folder everything else is in, or null. */
	get topFolder(): string | null {
		return this.top && this.below ? this.top : null;
	}
}

/** Asks the archive for its listing; the answer is never held as a whole. */
async function readListing(
	kind: ArchiveKind,
	archive: string,
	signal: AbortSignal
): Promise<ArchiveListing> {
	const listing = new ArchiveListing(kind);
	const cmd = kind === 'zip' ? 'unzip' : 'tar';
	let complaints = '';
	const code = await execLines(
		cmd,
		kind === 'zip' ? ['-l', '--', archive] : ['--numeric-owner', '-tvf', archive],
		{
			timeoutMs: UNLIMITED_MS,
			worker: {},
			signal,
			onLine: (line) => listing.take(line),
			onError: (line) => void (complaints = `${complaints}${line}\n`.slice(-4000))
		}
	);
	if (signal.aborted) throw new AgentError('cancelled', `${cmd} cancelled`);
	if (listing.escaping !== null)
		throw new AgentError('forbidden', `archive entry escapes the destination: ${listing.escaping}`);
	if (listing.strange !== null)
		throw new AgentError(
			'forbidden',
			`the archive holds something other than files, folders and links: ${listing.strange}`
		);
	if (code !== 0)
		throw new AgentError('exec_failed', `${cmd} exited with ${code}`, {
			code,
			stderr: complaints
		});
	return listing;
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
	// its programs may still write there: they are ended first (worker-leftovers.ts)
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
 * before: the archive was opened by root straight into the destination. Where that is a
 * folder somebody else writes to (an app's), a link waiting there under a name of the archive took
 * root's files to its end, `data -> /etc` and `data/x` in the archive. It is now opened in a new
 * folder inside the destination that only root enters, where nothing waits, and its content is put
 * in place from there by handle (`placeInto`): a folder of the archive never goes through a link.
 */
defineOp('fs.extract', async ({ archive, dest, stripTop }, ctx: OpContext) => {
	const kind = archiveKind(archive);
	if (!kind) throw new AgentError('bad_request', `${archive}: unsupported archive type`);
	const source = await holdArchive(archive);
	try {
		// the programs are given the file that is held, not its name: see holdArchive
		const file = `/proc/${process.pid}/fd/${source.fd}`;
		return await extractHeld(kind, file, (await source.stat()).size, dest, stripTop, ctx);
	} catch (e) {
		// what they say names the file as they were given it
		if (e instanceof AgentError && e.message.includes(`/proc/${process.pid}/fd/${source.fd}`))
			throw new AgentError(
				e.code,
				e.message.replaceAll(`/proc/${process.pid}/fd/${source.fd}`, archive),
				e.detail
			);
		throw e;
	} finally {
		await source.close();
	}
});

/**
 * The archive itself, held open for as long as it is worked on. A link in its place is refused, and
 * so is everything that is no file: an archive that waits where somebody else may write (an app's
 * folder) could be changed for a link to an archive only root reads, whose content root would then
 * have opened and handed to that account. What is listed is also what is opened afterwards: both
 * read the one file that is held, whatever the name points at by then.
 */
async function holdArchive(archive: string): Promise<FileHandle> {
	// O_NONBLOCK: a pipe of that name would never open
	const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
	const handle = await open(archive, flags).catch((e: NodeJS.ErrnoException) => {
		if (e.code === 'ELOOP')
			throw new AgentError('bad_request', `${archive}: a link, not an archive`);
		throw fsError(e, archive);
	});
	if ((await handle.stat()).isFile()) return handle;
	await handle.close();
	throw new AgentError('bad_request', `${archive}: not a file`);
}

/** Work in a new folder inside the held `into` that only root enters; nothing of it stays. */
async function inRoom<T>(
	into: FileHandle,
	dest: string,
	work: (room: FileHandle, staging: string) => Promise<T>
): Promise<T> {
	const staging = `.atc-extract-${randomBytes(6).toString('hex')}`;
	let closed: FileHandle | null = null;
	let room: FileHandle | null = null;
	opening.add(staging);
	try {
		await mkdir(extractNotes(), { recursive: true, mode: 0o700 });
		await writeFile(join(extractNotes(), staging), dest, { mode: 0o600 });
		// two folders: an archive may give the one it is opened in any mode, the one around it
		// stays root's alone
		closed = await makeDirIn(into, staging);
		room = await makeDirIn(closed, 'x');
		return await work(room, staging);
	} finally {
		await room?.close();
		await closed?.close();
		const removed = await removeIn(into, staging).then(
			() => true,
			() => false
		);
		// what could not be removed now is tried again later
		if (removed) await rm(join(extractNotes(), staging), { force: true }).catch(() => undefined);
		opening.delete(staging);
	}
}

async function extractHeld(
	kind: ArchiveKind,
	archive: string,
	size: number,
	dest: string,
	stripTop: boolean,
	ctx: OpContext
): Promise<{ ok: true; entries: number; bytes: number }> {
	const listing = await readListing(kind, archive, ctx.signal);
	const cap = expansionCap(size);
	if (listing.bytes > cap)
		throw new AgentError(
			'forbidden',
			`archive would expand to ${listing.bytes} bytes, above the cap of ${cap}`
		);
	const top = stripTop ? listing.topFolder : null;
	await mkdir(dest, { recursive: true });
	// the destination is looked up once, as it was written; below it nothing is followed
	const into = await pinDir(dest).catch((e: unknown) => {
		throw fsError(e, dest);
	});
	try {
		await inRoom(into, dest, async (room) => {
			ctx.emit('progress', { entries: 0, total: listing.entries });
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
		});
	} finally {
		await into.close();
	}
	ctx.emit('progress', { entries: listing.entries, total: listing.entries });
	return { ok: true as const, entries: listing.entries, bytes: listing.bytes };
}

/**
 * before: root wrote the archive under its name where it was to end up. In a folder somebody else
 * writes to (an app's), a link put there after the look at the name took root's writing to its end.
 * It is written in a folder only root enters and gets its name in one step, which takes no name
 * that is there.
 */
defineOp('fs.compress', async ({ paths, archive, format }, ctx: OpContext) => {
	if (await lstat(archive).catch(() => null))
		throw new AgentError('conflict', `${archive}: already exists`);
	const cwd = dirname(paths[0]!);
	const rel = paths.map((p) => {
		if (dirname(p) !== cwd)
			throw new AgentError('bad_request', 'all paths must share one parent directory');
		return basename(p);
	});
	const pin = (dir: string) =>
		pinDir(dir).catch((e: unknown) => {
			throw fsError(e, dir);
		});
	const from = await pin(cwd);
	try {
		const into = await pin(dirname(archive));
		try {
			return await inRoom(into, dirname(archive), async (room, staging) => {
				const name = format === 'zip' ? 'a.zip' : 'a.tar.gz';
				const out = `/proc/${process.pid}/fd/${room.fd}/${name}`;
				const run = {
					cwd: `/proc/${process.pid}/fd/${from.fd}`,
					timeoutMs: UNLIMITED_MS,
					worker: true,
					signal: ctx.signal
				} as const;
				// the folder of the work itself stays out, should it lie in what is packed
				if (format === 'zip') await zipOf(out, rel, staging, run);
				else
					await exec('tar', ['-czf', out, `--exclude=${staging}`, '--', ...rel], {
						...run,
						okCodes: [0, TAR_CHANGED]
					});
				await placeNew(room, name, into, basename(archive), archive);
				return { ok: true as const, size: (await lstat(held(into, basename(archive)))).size };
			});
		} finally {
			await into.close();
		}
	} finally {
		await from.close();
	}
});

/** Gives a file of a held folder its name in another one; whatever has that name stays. */
async function placeNew(
	from: { fd: number },
	name: string,
	into: { fd: number },
	as: string,
	path: string
): Promise<void> {
	try {
		await link(held(from, name), held(into, as));
	} catch (e) {
		// a disk without hard links (FAT, some network disks): a rename, which follows no link either
		if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EMLINK'].includes(codeOf(e)))
			throw fsError(e, path);
		if (await lstat(held(into, as)).catch(() => null))
			throw new AgentError('conflict', `${path}: already exists`);
		await rename(held(from, name), held(into, as)).catch((err: unknown) => {
			throw fsError(err, path);
		});
	}
}
