// Writing a file: in one step, never over a change nobody saw, never through a link.
import { randomUUID } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { link, lstat, mkdir, rename, rm, stat, unlink } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { fsError } from '../fs-error.ts';
import { oneAtATime } from '../one-at-a-time.ts';
import { createIn, giveMode, held, makeDirIn, pinDir, pinOwn } from '../pinned.ts';
import { defineOp } from './registry.ts';

/**
 * What a save compares to know the file is still the one that was read: the inode (a save by
 * rename makes a new one), the modification time to the nanosecond and the size. The time alone,
 * in milliseconds, misses a change made in the same millisecond or on a coarse clock.
 */
export const fileVersion = (st: { ino: bigint; mtimeNs: bigint; size: bigint }): string =>
	`${st.ino}:${st.mtimeNs}:${st.size}`;

/** Disks without hard links (FAT, some network ones) and folders, which have none anywhere. */
const NO_LINKS = new Set([
	'EPERM',
	'ENOTSUP',
	'EOPNOTSUPP',
	'ENOSYS',
	'EMLINK',
	'EACCES',
	// what the mounts of older rclones answer
	'EIO',
	'EISDIR'
]);
/**
 * Gives `from` the name `to` only if nothing has that name: in one step where the disk can (a second
 * name for the file, then the first one goes; the disk refuses the second name when it is taken).
 * Audit 2026-12-23: the name was looked at first and the file renamed over it later, for an upload
 * minutes or hours later; whatever got that name in between was replaced without the question
 * "overwrite?" ever being asked. Where the disk has no second names, and for a folder, the look
 * comes right before the rename: the gap is one call wide, not as long as the upload.
 */
export async function placeNew(
	from: string,
	to: string,
	says: string = to,
	hooks: { link?: typeof link } = {}
): Promise<void> {
	try {
		await (hooks.link ?? link)(from, to);
	} catch (e) {
		const code = (e as NodeJS.ErrnoException).code ?? '';
		if (code === 'EEXIST') throw new AgentError('conflict', `${says}: already exists`);
		if (!NO_LINKS.has(code)) throw e;
		if (await lstat(to).catch(() => null))
			throw new AgentError('conflict', `${says}: already exists`);
		await rename(from, to);
		return;
	}
	await unlink(from);
}

type WriteOpts = {
	mode?: number;
	createOnly: boolean;
	expectedMtime?: string;
	expectedVersion?: string;
	/** No folder between this one and the file may be a link. */
	below?: string;
};

/**
 * One write of a path at a time: two saves checked against the same version would otherwise both
 * pass the check and the later one would overwrite the earlier unseen.
 */
const atomicWrite = (path: string, data: Buffer, opts: WriteOpts) =>
	oneAtATime(`fs.write:${resolve(path)}`, () => writeChecked(path, data, opts));

/** Whether the file is still the one read (`expected*`); a file gone since is not. */
function stillAsRead(path: string, now: BigIntStats | null, opts: WriteOpts): void {
	const checked = opts.expectedVersion !== undefined || opts.expectedMtime !== undefined;
	if (!checked) return;
	if (!now) throw new AgentError('conflict', `${path}: deleted on disk since it was read`);
	const changed =
		(opts.expectedVersion !== undefined && fileVersion(now) !== opts.expectedVersion) ||
		(opts.expectedMtime !== undefined && now.mtime.toISOString() !== opts.expectedMtime);
	if (changed) throw new AgentError('conflict', `${path}: changed on disk since it was read`);
}

/**
 * Writes beside the file and renames over it. The version is checked before and once more right
 * before the rename: a change by another program (an editor over SSH) between the two is refused;
 * one in the instant between the last check and the rename cannot be, POSIX has no lock every
 * program honours.
 *
 * The folder is opened once and every step happens in it through that handle; the new file gets its
 * owner through its own handle. Audit 2026-12-23: the steps went by path, and in a folder an app may
 * write to the app could put a link in place of the new file between the write and the chown: root
 * then gave a file of the system to the app's account. `between` is a test's way in at that moment.
 */
export async function writeChecked(
	path: string,
	data: Buffer,
	opts: WriteOpts,
	between?: (tmp: string) => void | Promise<void>
) {
	const name = basename(path);
	const dir = opts.below
		? await pinOwn(opts.below, dirname(path))
		: await pinDir(dirname(path)).catch((e) => {
				throw fsError(e, path);
			});
	try {
		const existing = await lstat(held(dir, name), { bigint: true }).catch(() => null);
		if (existing && opts.createOnly) throw new AgentError('conflict', `${path}: already exists`);
		stillAsRead(path, existing, opts);
		if (existing && !existing.isFile())
			throw new AgentError('bad_request', `${path}: not a regular file`);
		// without the file's own name: a long one left no room for anything beside it
		const tmp = `.atc-${randomUUID()}.tmp`;
		const mode = opts.mode ?? (existing ? Number(existing.mode) & 0o7777 : 0o644);
		let made = false;
		try {
			const file = await createIn(dir, tmp, mode);
			made = true;
			let ours: BigIntStats;
			try {
				await file.writeFile(data);
				await between?.(join(dirname(path), tmp));
				if (existing) await file.chown(Number(existing.uid), Number(existing.gid));
				await giveMode(file, mode);
				// on the disk before it gets the name: a power cut must not leave the name on an
				// empty file
				await file.sync();
				ours = await file.stat({ bigint: true });
			} finally {
				await file.close();
			}
			// what is renamed into place is the file just written, not something put under its name
			const named = await lstat(held(dir, tmp), { bigint: true }).catch(() => null);
			if (named?.ino !== ours.ino || named.dev !== ours.dev)
				throw new AgentError(
					'conflict',
					`${path}: the folder was changed while the file was saved`
				);
			stillAsRead(path, await lstat(held(dir, name), { bigint: true }).catch(() => null), opts);
			if (opts.createOnly) await placeNew(held(dir, tmp), held(dir, name), path);
			else await rename(held(dir, tmp), held(dir, name));
			await dir.sync().catch(() => undefined);
		} catch (e) {
			if (made) await rm(held(dir, tmp), { force: true }).catch(() => undefined);
			throw e instanceof AgentError ? e : fsError(e, path);
		}
		const st = await lstat(held(dir, name), { bigint: true });
		return { size: Number(st.size), mtime: st.mtime.toISOString(), version: fileVersion(st) };
	} finally {
		await dir.close();
	}
}

defineOp(
	'fs.write',
	async ({ path, content, encoding, mode, createOnly, expectedMtime, expectedVersion, below }) => {
		const r = await atomicWrite(path, Buffer.from(content, encoding), {
			mode,
			createOnly,
			expectedMtime,
			expectedVersion,
			below
		});
		return { ok: true as const, ...r };
	}
);

/**
 * A folder others may write to: the umask takes those bits, so the mode is given to it afterwards.
 * It is made and opened through the folder above it, and only what was made here gets the mode: by
 * its path, another folder put there in between would have been opened to everyone.
 */
export async function mkdirOpen(path: string, mode: number): Promise<void> {
	await mkdir(dirname(path), { recursive: true, mode: 0o755 });
	const above = await pinDir(dirname(path));
	try {
		const made = await makeDirIn(above, basename(path));
		try {
			const st = await made.stat();
			// (a disk that keeps no modes shows others, and would not take this one either)
			if (st.uid === process.getuid?.() && (st.mode & 0o777) === 0o700) await giveMode(made, mode);
		} finally {
			await made.close();
		}
	} catch (e) {
		// there already: it stays as it is
		if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || !(await stat(path)).isDirectory())
			throw e;
	} finally {
		await above.close();
	}
}
