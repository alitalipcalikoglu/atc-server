// Copy or move a file or folder to any mounted disk. Within one disk a move is a rename; to another
// disk (USB, SMB, S3…) everything is copied, checked and only then removed from the source. What was
// written is removed again when anything fails, so a failed transfer changes nothing.
import { createReadStream, createWriteStream } from 'node:fs';
import {
	chmod,
	lchown,
	lstat,
	mkdir,
	readdir,
	readlink,
	rename,
	rm,
	symlink,
	utimes
} from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Stats } from 'node:fs';
import { defineOp } from './registry.ts';
import { fsError, isProtected } from './fs.ts';
import { roomAt } from '../../../src/lib/shared/disk-room.ts';
import { mountPoints, mountsWithin } from '../mounts.ts';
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
	{ signal, room, onProgress, forceCopy = false }: Options = {}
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
	if (await lstat(target).catch(() => null))
		throw new AgentError('conflict', `${target}: already exists`);

	if (move && !forceCopy) {
		try {
			await rename(source, target);
			return { bytes: 0, files: 0 };
		} catch (e) {
			if (codeOf(e) !== 'EXDEV')
				throw fsError(e, codeOf(e) === 'ENOENT' ? dirname(target) : source);
		}
	}

	const items = await listTree(source, signal).catch((e: unknown) => {
		throw e instanceof AgentError ? e : fsError(e, source);
	});
	const total = items.reduce((n, i) => n + (i.st.isFile() ? i.st.size : 0), 0);
	await lstat(dirname(target)).catch((e: unknown) => {
		throw fsError(e, dirname(target));
	});
	// some network disks report no size at all, a dead one nothing
	const space = await roomAt(dirname(target));
	if (space && space.free < total)
		throw new AgentError('bad_request', `${dirname(target)}: not enough free space`);

	await room?.(total);

	let bytes = 0;
	let files = 0;
	let created = false;
	let at = target;
	onProgress?.({ bytes, total });
	try {
		for (const { rel, st } of items) {
			if (signal?.aborted) throw new AgentError('internal', 'transfer cancelled');
			const src = join(source, rel);
			at = join(target, rel);
			if (st.isDirectory()) {
				await mkdir(at, { mode: 0o700 });
				created = true;
			} else if (st.isSymbolicLink()) {
				await symlink(await readlink(src), at).catch((e: unknown) => {
					throw UNSUPPORTED.has(codeOf(e))
						? new AgentError('bad_request', `${at}: this disk cannot store symbolic links`)
						: e;
				});
				created = true;
				await ifSupported(lchown(at, st.uid, st.gid));
			} else {
				const out = createWriteStream(at, { flags: 'wx', mode: 0o600 });
				out.once('open', () => (created = true));
				let size = 0;
				const count = new Transform({
					transform(chunk: Buffer, _enc, done) {
						size += chunk.length;
						bytes += chunk.length;
						onProgress?.({ bytes, total });
						done(null, chunk);
					}
				});
				await pipeline(createReadStream(src, { highWaterMark: 1024 * 1024 }), count, out, {
					signal
				});
				const [now, written] = [await lstat(src), await lstat(at)];
				if (move && (now.size !== size || now.mtimeMs !== st.mtimeMs))
					throw new AgentError('conflict', `${src}: changed while it was being moved`);
				if (written.size !== size)
					throw new AgentError('exec_failed', `${at}: written size does not match`);
				files++;
			}
		}
		// children first: writing into a folder changes its time, and its mode may forbid writing
		for (const { rel, st } of [...items].reverse()) {
			if (st.isSymbolicLink()) continue;
			at = join(target, rel);
			// chown clears setuid bits, so the mode comes after it
			await ifSupported(lchown(at, st.uid, st.gid));
			await ifSupported(chmod(at, st.mode & 0o7777));
			await ifSupported(utimes(at, st.atime, st.mtime));
		}
	} catch (e) {
		if (created) await rm(target, { recursive: true, force: true }).catch(() => undefined);
		throw e instanceof AgentError ? e : fsError(e, at);
	}
	if (move)
		await rm(source, { recursive: true }).catch((e: unknown) => {
			throw new AgentError(
				'exec_failed',
				`copied to ${target}, but the source could not be removed: ${fsError(e, source).message}`
			);
		});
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
