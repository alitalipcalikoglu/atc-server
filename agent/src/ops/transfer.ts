// Copy or move a file or folder to any mounted disk. Within one disk a move is a rename; to another
// disk (USB, SMB, S3…) everything is copied, checked and only then removed from the source. What was
// written is removed again when anything fails, so a failed transfer changes nothing.
import {
	lchown,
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
import { fsError, isProtected } from './fs.ts';
import { roomAt } from '../../../src/lib/shared/disk-room.ts';
import { mountPoints, mountsWithin } from '../mounts.ts';
import { createIn, held, HeldTree, makeDirIn, openSeen, pinDir, removeIn } from '../pinned.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';

type Item = { rel: string; st: Stats };
export type TransferProgress = { bytes: number; total: number };
type Options = {
	signal?: AbortSignal;
	/** Asked before anything is written; a move that is a rename does not ask. */
	room?: (bytes: number) => Promise<void>;
	onProgress?: (p: TransferProgress) => void;
	/** Test hook: treat the target as another disk. */
	forceCopy?: boolean;
	/** Test hook: runs right before a listed file is opened to be read. */
	between?: (src: string) => void | Promise<void>;
};

const codeOf = (e: unknown): string => (e as NodeJS.ErrnoException).code ?? '';
/** Network and FAT disks have no owners, modes or exact times: the content still counts as copied. */
const UNSUPPORTED = new Set([
	'EPERM',
	'EACCES',
	'ENOTSUP',
	'EOPNOTSUPP',
	'EINVAL',
	'ENOSYS',
	'EIO'
]);
const ifSupported = (p: Promise<void>): Promise<void> =>
	p.catch((e: unknown) => {
		if (!UNSUPPORTED.has(codeOf(e))) throw e;
	});

async function listTree(root: string, signal?: AbortSignal): Promise<Item[]> {
	const items: Item[] = [];
	const walk = async (rel: string): Promise<void> => {
		if (signal?.aborted) throw new AgentError('internal', 'transfer cancelled');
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
	{ signal, room, onProgress, forceCopy = false, between }: Options = {}
): Promise<{ bytes: number; files: number }> {
	const source = resolve(from);
	const target = resolve(to);
	if (target === source) throw new AgentError('conflict', `${target}: already exists`);
	if (target.startsWith(source === '/' ? '/' : `${source}/`))
		throw new AgentError('bad_request', `${target}: is inside ${source}`);
	if (move) {
		if (isProtected(source)) throw new AgentError('forbidden', `${source}: protected path`);
		const [mounted] = mountsWithin(await mountPoints(), source);
		if (mounted) throw new AgentError('forbidden', `${mounted}: a disk is mounted here`);
	}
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
		const r = await copyInto(source, target, into, { move, signal, room, onProgress, between });
		if (out)
			await removeIn(out, basename(source)).catch((e: unknown) => {
				throw new AgentError(
					'exec_failed',
					`copied to ${target}, but the source could not be removed: ${e instanceof Error ? e.message : String(e)}`
				);
			});
		return r;
	} finally {
		await into.close();
		await out?.close();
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
	{ move, signal, room, onProgress, between }: Options & { move: boolean }
): Promise<{ bytes: number; files: number }> {
	const name = basename(target);
	const items = await listTree(source, signal).catch((e: unknown) => {
		throw e instanceof AgentError ? e : fsError(e, source);
	});
	const total = items.reduce((n, i) => n + (i.st.isFile() ? i.st.size : 0), 0);
	// some network disks report no size at all, a dead one nothing
	const space = await roomAt(dirname(target));
	if (space && space.free < total)
		throw new AgentError('bad_request', `${dirname(target)}: not enough free space`);

	await room?.(total);

	let bytes = 0;
	let files = 0;
	let created = false;
	let at = target;
	const block = Buffer.allocUnsafe(1024 * 1024);
	/** The copy when it is a folder, and the folders open along the way into it. */
	let top: FileHandle | null = null;
	let tree: HeldTree | null = null;
	const folderOf = async (rel: string): Promise<FileHandle> =>
		rel === '' ? into : tree!.folder(dirname(rel) === '.' ? '' : dirname(rel));
	const meta = async (entry: FileHandle, st: Stats): Promise<void> => {
		// chown clears setuid bits, so the mode comes after it
		await ifSupported(entry.chown(st.uid, st.gid));
		await ifSupported(entry.chmod(st.mode & 0o7777));
		// as seconds with their fraction: a Date holds whole milliseconds only
		await ifSupported(entry.utimes(st.atimeMs / 1000, st.mtimeMs / 1000));
	};
	onProgress?.({ bytes, total });
	try {
		for (const { rel, st } of items) {
			if (signal?.aborted) throw new AgentError('internal', 'transfer cancelled');
			const src = join(source, rel);
			at = join(target, rel);
			const dir = await folderOf(rel);
			const entry = rel === '' ? name : basename(rel);
			if (st.isDirectory()) {
				const made = await makeDirIn(dir, entry);
				created = true;
				if (rel !== '') await made.close();
				else tree = new HeldTree((top = made));
			} else if (st.isSymbolicLink()) {
				await symlink(await readlink(src), held(dir, entry)).catch((e: unknown) => {
					throw UNSUPPORTED.has(codeOf(e))
						? new AgentError('bad_request', `${at}: this disk cannot store symbolic links`)
						: e;
				});
				created = true;
				await ifSupported(lchown(held(dir, entry), st.uid, st.gid));
			} else {
				await between?.(src);
				// the file that was listed, itself: not what a link put there since points at
				const input = await openSeen(src, st);
				if (!input) throw new AgentError('conflict', `${src}: changed while it was being copied`);
				let output: FileHandle | null = null;
				try {
					output = await createIn(dir, entry, 0o600);
					created = true;
					// read and written through the two handles: a stream made from a handle keeps it open
					// until the stream is gone
					let size = 0;
					for (;;) {
						if (signal?.aborted) throw new AgentError('internal', 'transfer cancelled');
						const { bytesRead } = await input.read(block, 0, block.length, null);
						if (bytesRead === 0) break;
						for (let off = 0; off < bytesRead;)
							off += (await output.write(block, off, bytesRead - off)).bytesWritten;
						size += bytesRead;
						bytes += bytesRead;
						onProgress?.({ bytes, total });
					}
					const [now, written] = [await input.stat(), await output.stat()];
					if (move && (now.size !== size || now.mtimeMs !== st.mtimeMs))
						throw new AgentError('conflict', `${src}: changed while it was being moved`);
					if (written.size !== size)
						throw new AgentError('exec_failed', `${at}: written size does not match`);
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
		if (created) await removeIn(into, name).catch(() => undefined);
		throw e instanceof AgentError ? e : fsError(e, at);
	}
	await tree?.close();
	await top?.close();
	return { bytes, files };
}

defineOp('fs.transfer', async ({ from, to, move }, ctx) => {
	let last = 0;
	const r = await transfer(from, to, move, {
		signal: ctx.signal,
		room: ctx.room,
		onProgress: (p) => {
			const now = Date.now();
			if (now - last < 1000) return;
			last = now;
			ctx.emit('progress', p);
		}
	});
	return { ok: true as const, ...r };
});
