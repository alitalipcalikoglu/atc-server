// Copy or move a file or folder to any mounted disk. Within one disk a move is a rename; to another
// disk (USB, SMB, S3…) everything is copied, checked and only then removed from the source. What was
// written is removed again when anything fails, so a failed transfer changes nothing.
import { setTimeout as sleep } from 'node:timers/promises';
import { errMessage } from '../../../src/lib/shared/error-message.ts';
import { noteHalf } from '../half-work.ts';
import {
	lchown,
	link,
	lstat,
	readdir,
	readlink,
	rename,
	symlink,
	type FileHandle
} from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import type { Stats } from 'node:fs';
import { defineOp } from './registry.ts';
import { assertMayGo } from '../protected-paths.ts';
import { fsError } from '../fs-error.ts';
import { reserveOf, roomAt, type Room } from '../../../src/lib/shared/disk-room.ts';
import { noSpace } from '../disk-guard.ts';
import { REMOTE_DISK_CACHE } from '../mounts.ts';
import {
	assertItself,
	createIn,
	held,
	HeldTree,
	makeDirIn,
	openSeen,
	pinDir,
	removeIn
} from '../pinned.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { exec } from '../exec.ts';
import { currentSignal } from '../cancel.ts';
import { mountPath } from './remote-disk-config.ts';
import { pendingUploads } from './remote-disks.ts';
import { remoteDiskNames } from './remote-disk-units.ts';

type Item = { rel: string; st: Stats };
export type TransferProgress = { bytes: number; total: number };
/** Owners, modes or times the target disk did not take: how many entries, and the first reason. */
export type Skipped = { count: number; reason: string };
export type Transferred = { bytes: number; files: number; skipped?: Skipped };
type Options = {
	signal?: AbortSignal;
	/** Asked before anything is written; a move that is a rename does not ask. */
	room?: (bytes: number) => Promise<void>;
	onProgress?: (p: TransferProgress) => void;
	/** The folders on the way to the target have to be themselves, none of them a link. */
	real?: boolean;
	/** Test hook: treat the target as another disk. */
	forceCopy?: boolean;
	/** Test hook: runs right before a listed file is opened to be read. */
	between?: (src: string) => void | Promise<void>;
	/** Test hook: runs when everything is copied, before the source of a move is looked at again. */
	copied?: () => void | Promise<void>;
	/** Waits before the next file while uploads of a remote disk are behind; tests give their own. */
	pace?: (signal?: AbortSignal) => Promise<void>;
	/** Makes the copy last on its disk before the source of a move goes; tests give their own. */
	settle?: (target: string, signal?: AbortSignal) => Promise<void>;
};

const codeOf = (e: unknown): string => (e as NodeJS.ErrnoException).code ?? '';
/**
 * Network and FAT disks have no owners, modes or exact times: the content still counts as copied,
 * and the answer says how many entries lost them. An error of the disk itself (EIO) is none of
 * these: it ends the transfer (before: it was passed over like the rest, and a move then
 * removed the source).
 */
const UNSUPPORTED = new Set(['EPERM', 'EACCES', 'ENOTSUP', 'EOPNOTSUPP', 'EINVAL', 'ENOSYS']);

/** How long uploads of a remote disk may make no progress before a move gives up on them. */
export const UPLOAD_STALL_MS = 10 * 60_000;

/**
 * The copy is on its disk, not only in the memory of the kernel; and on a disk mounted through
 * rclone it has left the local cache for the server it belongs to. Audit 2026-12-23: the source of
 * a move was removed right after the last write, and a power cut then left neither.
 */
export async function settleTarget(target: string, signal = currentSignal()): Promise<void> {
	await exec('sync', ['-f', '--', target], { timeoutMs: 3_600_000, signal });
	const disk = (await remoteDiskNames()).find((n) => `${target}/`.startsWith(`${mountPath(n)}/`));
	if (!disk) return;
	let left = await pendingUploads(disk);
	let moved = performance.now();
	while (left > 0) {
		if (signal?.aborted) throw new AgentError('cancelled', 'transfer cancelled');
		if (performance.now() - moved > UPLOAD_STALL_MS)
			throw new Error(`${left} files still wait for their upload to ${disk}`);
		await sleep(2000);
		const now = await pendingUploads(disk);
		if (now < left) moved = performance.now();
		left = now;
	}
}

/**
 * For a copy to one of the panel's remote disks: before each file, waits while the disk that holds
 * what is still to be uploaded has less than twice its reserve left and uploads are going on. The
 * copy then runs as fast as the link, not as fast as the local disk, and the disk guard does not
 * have to stop it at the floor. Waits no longer than uploads make progress; after that the guard
 * decides. Null for any other target. Audit 2026-12-23.
 */
export async function uploadPace(
	target: string,
	deps: {
		names?: () => Promise<string[]>;
		pending?: (name: string) => Promise<number>;
		room?: () => Promise<Room | null>;
		waitMs?: number;
		stallMs?: number;
	} = {}
): Promise<((signal?: AbortSignal) => Promise<void>) | null> {
	const disk = (await (deps.names ?? remoteDiskNames)()).find((n) =>
		`${target}/`.startsWith(`${mountPath(n)}/`)
	);
	if (!disk) return null;
	const pending = deps.pending ?? pendingUploads;
	const room = deps.room ?? (() => roomAt(REMOTE_DISK_CACHE));
	const tight = async (): Promise<boolean> => {
		const r = await room().catch(() => null);
		return r !== null && r.free < 2 * reserveOf(r.total);
	};
	return async (signal) => {
		if (!(await tight())) return;
		let left = await pending(disk);
		let moved = performance.now();
		while (left > 0 && performance.now() - moved <= (deps.stallMs ?? UPLOAD_STALL_MS)) {
			if (signal?.aborted) throw new AgentError('cancelled', 'transfer cancelled');
			await sleep(deps.waitMs ?? 2000);
			if (!(await tight())) return;
			const now = await pending(disk);
			if (now < left) moved = performance.now();
			left = now;
		}
	};
}

/** What differs between the tree as it was listed and as it is now; null when nothing does. */
export function changedSince(before: readonly Item[], now: readonly Item[]): string | null {
	const was = new Map(before.map((i) => [i.rel, i.st]));
	for (const { rel, st } of now) {
		const old = was.get(rel);
		if (!old) return `${rel || '.'}: new`;
		was.delete(rel);
		if (old.isDirectory() !== st.isDirectory() || old.isFile() !== st.isFile())
			return `${rel || '.'}: replaced`;
		// writing into a folder changes its time: its entries say what changed
		if (!st.isDirectory() && (old.size !== st.size || old.mtimeMs !== st.mtimeMs))
			return `${rel || '.'}: written to`;
	}
	const [gone] = was.keys();
	return gone === undefined ? null : `${gone || '.'}: removed`;
}

async function listTree(root: string, signal?: AbortSignal): Promise<Item[]> {
	const items: Item[] = [];
	const walk = async (rel: string): Promise<void> => {
		if (signal?.aborted) throw new AgentError('cancelled', 'transfer cancelled');
		const path = join(root, rel);
		const st = await lstat(path);
		if (!st.isFile() && !st.isDirectory() && !st.isSymbolicLink())
			throw new AgentError('bad_request', `${path}: sockets and devices cannot be copied`);
		items.push({ rel, st });
		if (st.isDirectory()) for (const n of await readdir(path)) await walk(join(rel, n));
	};
	await walk('');
	return items;
}

export async function transfer(
	from: string,
	to: string,
	move: boolean,
	{ signal, room, real, onProgress, forceCopy = false, between, copied, settle }: Options = {}
): Promise<Transferred> {
	const source = resolve(from);
	const target = resolve(to);
	if (target === source) throw new AgentError('conflict', `${target}: already exists`);
	if (target.startsWith(source === '/' ? '/' : `${source}/`))
		throw new AgentError('bad_request', `${target}: is inside ${source}`);
	const name = basename(target);
	// the folder the copy goes into is held from here on, and for a move the one the source leaves:
	// their paths are not looked up a second time
	const into = await pinDir(dirname(target)).catch((e: unknown) => {
		throw fsError(e, dirname(target));
	});
	const out = move
		? await pinDir(dirname(source)).catch(async (e: unknown) => {
				await into.close();
				throw fsError(e, source);
			})
		: null;
	try {
		if (real) await assertItself(into, dirname(target));
		if (out) await assertMayGo(source, out);
		if (await lstat(held(into, name)).catch(() => null))
			throw new AgentError('conflict', `${target}: already exists`);
		if (out && !forceCopy) {
			try {
				await rename(held(out, basename(source)), held(into, name));
				return { bytes: 0, files: 0 };
			} catch (e) {
				if (codeOf(e) !== 'EXDEV') throw fsError(e, source);
			}
		}
		const seen: Item[] = [];
		const r = await copyInto(source, target, into, {
			move,
			signal,
			room,
			onProgress,
			between,
			seen
		});
		if (out) {
			await copied?.();
			// What was written to the source since it was listed is not in the copy: a move of
			// hours beside a running app. Audit 2026-12-23: the source went all the same, with the
			// files made meanwhile, and the move counted as done.
			const changed = changedSince(seen, await listTree(source, signal));
			if (changed !== null) {
				await removeIn(into, name).catch(() => undefined);
				throw new AgentError(
					'conflict',
					`${source}: written to while it was being moved (${changed}); nothing was moved`
				);
			}
			await (settle ?? settleTarget)(target, signal).catch((e: unknown) => {
				throw new AgentError(
					'exec_failed',
					`copied to ${target}, but the copy is not safely on its disk yet, so the source was kept: ${errMessage(e)}`
				);
			});
		}
		if (out)
			await removeIn(out, basename(source)).catch((e: unknown) => {
				throw new AgentError(
					'exec_failed',
					`copied to ${target}, but the source could not be removed: ${errMessage(e)}`
				);
			});
		return r;
	} finally {
		await into.close();
		await out?.close();
	}
}

/**
 * What the copy takes on the disk (`needed`): the blocks a file holds, not the size it shows (a disk
 * image with holes), and a file with several names once. Audit 2026-12-23: both were counted in full,
 * written in full, and a transfer with room enough was refused. `total`: the bytes to read.
 */
function sizeOf(items: readonly Item[]): { needed: number; total: number } {
	const linked = new Set<string>();
	let needed = 0;
	let total = 0;
	for (const { st } of items) {
		if (!st.isFile()) continue;
		total += st.size;
		const id = `${st.dev}:${st.ino}`;
		if (st.nlink > 1 && linked.has(id)) continue;
		linked.add(id);
		needed += Math.min(st.size, st.blocks * 512);
	}
	return { needed, total };
}

/**
 * The bytes of one file, holes left as holes; how many there were. Read and written through the two
 * handles: a stream made from a handle keeps it open until the stream is gone.
 */
async function copyContent(
	input: FileHandle,
	output: FileHandle,
	{ block, zeros }: { block: Buffer; zeros: Buffer },
	signal: AbortSignal | undefined,
	onRead: (bytes: number) => void
): Promise<number> {
	let size = 0;
	let holes = false;
	for (;;) {
		if (signal?.aborted) throw new AgentError('cancelled', 'transfer cancelled');
		const { bytesRead } = await input.read(block, 0, block.length, null);
		if (bytesRead === 0) break;
		// a stretch of nothing is left out and stays a hole in the copy
		if (block.subarray(0, bytesRead).equals(zeros.subarray(0, bytesRead))) holes = true;
		else
			for (let off = 0; off < bytesRead;)
				off += (await output.write(block, off, bytesRead - off, size + off)).bytesWritten;
		size += bytesRead;
		onRead(bytesRead);
	}
	// a hole at the end is made by the length
	if (holes) await output.truncate(size);
	return size;
}

/** Refuses a copy whose source changed on the way, or that is not on the disk as it was written. */
async function sameAfter(c: {
	input: FileHandle;
	output: FileHandle;
	size: number;
	st: Stats;
	src: string;
	at: string;
	move: boolean;
}): Promise<void> {
	const [now, written] = [await c.input.stat(), await c.output.stat()];
	if (c.move && (now.size !== c.size || now.mtimeMs !== c.st.mtimeMs))
		throw new AgentError('conflict', `${c.src}: changed while it was being moved`);
	if (written.size !== c.size)
		throw new AgentError('exec_failed', `${c.at}: written size does not match`);
}

/** A second name of a file that is copied already; false when the disk has no (more) links. */
async function linkedTo(first: string, name: string): Promise<boolean> {
	try {
		await link(first, name);
		return true;
	} catch (e) {
		if (!UNSUPPORTED.has(codeOf(e)) && codeOf(e) !== 'EMLINK') throw e;
		return false;
	}
}

/**
 * The copy itself, into the held folder. Every entry is made through the handle of its folder and
 * gets its owner, mode and times through its own: a name swapped for a link meanwhile, at the source
 * or at the target, is refused instead of followed. Audit 2026-12-23: the source was opened by name
 * after it had been looked at, and the copy got its mode by name: with a link put in between, root
 * read a file of the system into the copy or gave one the mode of the app's file.
 */
export async function copyInto(
	source: string,
	target: string,
	into: FileHandle,
	{
		move,
		signal,
		room,
		onProgress,
		between,
		pace,
		seen
	}: Options & { move: boolean; /** Filled with the tree as it was listed. */ seen?: Item[] }
): Promise<Transferred> {
	const name = basename(target);
	const items = await listTree(source, signal).catch((e: unknown) => {
		throw e instanceof AgentError ? e : fsError(e, source);
	});
	seen?.push(...items);
	const { needed, total } = sizeOf(items);
	// some network disks report no size at all, a dead one nothing
	const space = await roomAt(dirname(target));
	if (space && space.free < needed)
		throw noSpace({ ...space, path: dirname(target), need: needed });

	await room?.(needed);

	let bytes = 0;
	let files = 0;
	let created = false;
	/** Takes back the note that the copy is not whole yet (half-work.ts). */
	let whole: () => Promise<void> = () => Promise.resolve();
	let at = target;
	const buffers = { block: Buffer.allocUnsafe(1024 * 1024), zeros: Buffer.alloc(1024 * 1024) };
	/** The copy when it is a folder, and the folders open along the way into it. */
	let top: FileHandle | null = null;
	let tree: HeldTree | null = null;
	const folderOf = async (rel: string): Promise<FileHandle> =>
		rel === '' ? into : tree!.folder(dirname(rel) === '.' ? '' : dirname(rel));
	const skipped: Skipped = { count: 0, reason: '' };
	const ifSupported = async (p: Promise<void>): Promise<boolean> => {
		try {
			await p;
			return true;
		} catch (e) {
			if (!UNSUPPORTED.has(codeOf(e))) throw e;
			skipped.reason ||= errMessage(e);
			return false;
		}
	};
	/** One entry counts once, whichever of owner, mode and time its disk did not take. */
	const kept = (...taken: boolean[]): void => {
		if (taken.includes(false)) skipped.count++;
	};
	/** The first name of each file that has several: the later ones are made as links to it. */
	const firstOf = new Map<string, string>();
	const meta = async (entry: FileHandle, st: Stats): Promise<void> => {
		// chown clears setuid bits, so the mode comes after it
		const owner = await ifSupported(entry.chown(st.uid, st.gid));
		const mode = await ifSupported(entry.chmod(st.mode & 0o7777));
		// as seconds with their fraction: a Date holds whole milliseconds only
		kept(owner, mode, await ifSupported(entry.utimes(st.atimeMs / 1000, st.mtimeMs / 1000)));
	};
	onProgress?.({ bytes, total });
	const wait = pace ?? (await uploadPace(target));
	try {
		for (const { rel, st } of items) {
			if (signal?.aborted) throw new AgentError('cancelled', 'transfer cancelled');
			if (st.isFile()) await wait?.(signal);
			const src = join(source, rel);
			at = join(target, rel);
			const dir = await folderOf(rel);
			const entry = rel === '' ? name : basename(rel);
			if (st.isDirectory()) {
				const made = await makeDirIn(dir, entry);
				created = true;
				if (rel === '') whole = await noteHalf(target, 'copy');
				if (rel !== '') await made.close();
				else tree = new HeldTree((top = made));
			} else if (st.isSymbolicLink()) {
				await symlink(await readlink(src), held(dir, entry)).catch((e: unknown) => {
					throw UNSUPPORTED.has(codeOf(e))
						? new AgentError('bad_request', `${at}: this disk cannot store symbolic links`)
						: e;
				});
				created = true;
				kept(await ifSupported(lchown(held(dir, entry), st.uid, st.gid)));
			} else {
				// a second name of a file that is copied already: a link to it, not the content again
				const id = st.nlink > 1 && rel !== '' ? `${st.dev}:${st.ino}` : null;
				const first = id === null ? undefined : firstOf.get(id);
				if (first !== undefined) {
					// a disk without links gets the content once more
					if (await linkedTo(held(await folderOf(first), basename(first)), held(dir, entry))) {
						files++;
						continue;
					}
				}
				if (id !== null && first === undefined) firstOf.set(id, rel);
				await between?.(src);
				// the file that was listed, itself: not what a link put there since points at
				const input = await openSeen(src, st);
				if (!input) throw new AgentError('conflict', `${src}: changed while it was being copied`);
				let output: FileHandle | null = null;
				try {
					output = await createIn(dir, entry, 0o600);
					created = true;
					if (rel === '') whole = await noteHalf(target, 'copy');
					const size = await copyContent(input, output, buffers, signal, (n) => {
						bytes += n;
						onProgress?.({ bytes, total });
					});
					await sameAfter({ input, output, size, st, src, at, move });
					await meta(output, st);
					files++;
				} finally {
					await input.close();
					await output?.close();
				}
			}
		}
		// folders last and children first: writing into a folder changes its time, and its mode may
		// forbid writing
		for (const { rel, st } of [...items].reverse()) {
			if (!st.isDirectory()) continue;
			at = join(target, rel);
			await meta(rel === '' ? top! : await tree!.folder(rel), st);
		}
	} catch (e) {
		await tree?.close();
		await top?.close();
		// the note stays when the half copy could not be removed: the next start tries again
		if (created) await removeIn(into, name).then(whole, () => undefined);
		throw e instanceof AgentError ? e : fsError(e, at);
	}
	await tree?.close();
	await top?.close();
	await whole();
	return { bytes, files, ...(skipped.count > 0 ? { skipped } : {}) };
}

defineOp('fs.transfer', async ({ from, to, move, real }, ctx) => {
	let last = 0;
	const r = await transfer(from, to, move, {
		real,
		signal: ctx.signal,
		room: ctx.room,
		onProgress: (p) => {
			const now = performance.now();
			if (now - last < 1000) return;
			last = now;
			ctx.emit('progress', p);
		}
	});
	return { ok: true as const, ...r };
});
