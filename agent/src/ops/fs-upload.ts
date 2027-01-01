// Uploads: the pieces arrive as separate requests, so what is under way is kept here.
import { randomUUID } from 'node:crypto';
import {
	type FileHandle,
	lstat,
	mkdir,
	readdir,
	readFile,
	readlink,
	rename,
	rm,
	rmdir,
	stat,
	writeFile
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { OpParams } from '../../../src/lib/shared/agent/ops.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { type Hold, isShort } from '../../../src/lib/shared/disk-room.ts';
import { askDisk, isNetwork } from '../../../src/lib/shared/node/disk-ask.ts';
import { belowFloor, cachesShort, holds, LOOK_MS, noSpace, uploadCaches } from '../disk-guard.ts';
import { fsError } from '../fs-error.ts';
import { log } from '../log.ts';
import { type FileSystem, fileSystemAt, sameFileSystem } from '../mounts.ts';
import { oneAtATime } from '../one-at-a-time.ts';
import { createIn, entryIn, giveMode, held, makeDirIn, pinDir, pinIn } from '../pinned.ts';
import { placeNew } from './fs-write.ts';
import { defineOp } from './registry.ts';

type Upload = {
	id: string;
	path: string;
	/** The folder it goes to, held open: what its path names may be another one by the end. */
	folder: FileHandle;
	stage: Stage;
	file: FileHandle;
	size: number;
	received: number;
	/** Whether the one who uploads agreed to replace what has the name. */
	overwrite: boolean;
	/** The mode it was asked to get; without one it keeps that of the file it replaces. */
	mode: number | undefined;
	/** The room promised to it: what has not arrived yet. */
	hold: Hold;
	/**
	 * The disks it fills: its folder's, and for a remote disk the one where files wait until they
	 * are uploaded (before: a slow link let an upload fill the system disk).
	 */
	fills: string[];
	/** When its last piece came. */
	at: number;
	/** When its disk was looked at last. */
	looked: number;
};
/**
 * The unfinished file has a folder of its own beside its place, which only root may enter: what is
 * put in place at the end is what was written, nobody can exchange it in between. Some network
 * disks let others in all the same (the mount decides who may); there the file is told by `mark`.
 */
type Stage = {
	name: string;
	dir: FileHandle;
	/** The name of the file in it, which nobody else knows. */
	part: string;
	/**
	 * The file itself, open without being read. A disk that numbers its files anew each time keeps the
	 * number of one that is open (looked at on NFS, SMB and rclone's mounts).
	 */
	mark: FileHandle;
};
const uploads = new Map<string, Upload>();
/**
 * One step of an upload at a time. Pieces sent side by side were each measured against what had
 * arrived before any of them, and together went past the size that was declared and made room for.
 */
const inTurn = <T>(id: string, work: (u: Upload) => Promise<T>): Promise<T> =>
	oneAtATime(`upload:${id}`, async () => {
		const u = uploads.get(id);
		if (!u) throw new AgentError('not_found', 'upload not found');
		return work(u);
	});
const sameFile = (a: { dev: number; ino: number }, b: { dev: number; ino: number }): boolean =>
	a.dev === b.dev && a.ino === b.ino;
/** Whether what has the name of the unfinished file is the one that was made there. */
async function stillOurs({ dir, part, mark }: Stage): Promise<boolean> {
	const [named, made] = await Promise.all([lstat(held(dir, part)), mark.stat()]);
	return named.isFile() && sameFile(named, made);
}
/** Nobody sends any more: the browser went away with the panel. A slow one sends every few seconds. */
export const UPLOAD_IDLE_MS = 30 * 60_000;
const STAGE_NAME = /^\.atc-upload-[0-9a-f]{8}$/;
/** As agents before 1.68.25 named their unfinished files, which had no folder of their own. */
const EARLIER_NAME = /^\..+\.atc-upload-[0-9a-f]{8}$/;
/**
 * One file for each upload that runs: this agent's memory is all that knows of its unfinished file,
 * and an agent that ends leaves that where it is. Root's own folder.
 */
const uploadNotes = () => process.env.ATC_UPLOAD_NOTES ?? '/var/cache/atc-server/uploads';

/** Takes the emptied folder of an upload away; false when it could not go (a later sweep tries). */
async function clearStage(folder: FileHandle, { name, dir, mark }: Stage): Promise<boolean> {
	await mark.close().catch(() => undefined);
	await dir.close().catch(() => undefined);
	// (one that holds anything stays: that is not ours)
	return rmdir(held(folder, name)).then(
		() => true,
		() => false
	);
}

/** Ends an upload that will not be finished; within its turn. */
async function letGo(u: Upload): Promise<void> {
	uploads.delete(u.id);
	u.hold.end();
	await u.file.close().catch(() => undefined);
	// null: the disk does not say
	const ours = await stillOurs(u.stage).catch(() => null);
	if (ours) await rm(held(u.stage.dir, u.stage.part), { force: true }).catch(() => undefined);
	const cleared = await clearStage(u.folder, u.stage);
	await u.folder.close().catch(() => undefined);
	// what could not be removed now is tried again later: its note stays. What somebody else put in
	// its place is not looked for again.
	if (cleared || ours === false)
		await rm(join(uploadNotes(), u.id), { force: true }).catch(() => undefined);
	else await settle(u.id).catch(() => false);
}
export async function dropIdleUploads(now = Date.now()): Promise<void> {
	const idle = (u: Upload): boolean => now - u.at > UPLOAD_IDLE_MS;
	for (const { id } of [...uploads.values()].filter(idle))
		// asked again in its turn: a piece may have come, or its end
		await inTurn(id, async (u) => (idle(u) ? letGo(u) : undefined)).catch(() => undefined);
}
setInterval(() => void dropIdleUploads(), 60_000).unref();

/** `tmp`: the folder of the upload and in it `part`; without `part` the file of an earlier agent. */
type Note = { tmp: string; part?: string; ino: number; fs?: FileSystem };
/**
 * Removes the unfinished file a note tells of. `later`: nobody can say yet. A disk that is not mounted
 * shows an empty folder in its place, so "not there" counts only on the file system it was made on.
 */
async function removeLeft({ tmp, part, ino, fs }: Note): Promise<'removed' | 'gone' | 'later'> {
	const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';
	const dir = dirname(tmp);
	const here = await fileSystemAt(dir);
	if (fs && !sameFileSystem(fs, here)) return 'later';
	try {
		// asked first: a disk that does not answer is not touched
		if (!(await askDisk(dir, true))) return 'later';
		// looked at and removed in one held folder: its path could name another one in between
		const folder = await pinDir(dir);
		try {
			const at = held(folder, basename(tmp));
			const st = await lstat(at);
			if (part === undefined) {
				if (!st.isFile() || st.ino !== ino) return 'gone';
				await rm(at);
				return 'removed';
			}
			// Some network disks number their files anew each time. The file is known there by its name:
			// nobody was told it, and nothing else in the folder is touched.
			if (!st.isDirectory() || (st.ino !== ino && !(fs && isNetwork(fs)))) return 'gone';
			const stage = await pinIn(folder, basename(tmp));
			try {
				await rm(held(stage, part), { force: true });
			} finally {
				await stage.close().catch(() => undefined);
			}
			return await rmdir(at).then(
				() => 'removed' as const,
				(e: NodeJS.ErrnoException) => {
					if (e.code === 'ENOTEMPTY' || e.code === 'EEXIST') return 'gone' as const;
					throw e;
				}
			);
		} finally {
			await folder.close().catch(() => undefined);
		}
	} catch (e) {
		// (it may have been unmounted since)
		if (!missing(e)) return 'later';
		return !fs || sameFileSystem(fs, await fileSystemAt(dir)) ? 'gone' : 'later';
	}
}
/** One note of an upload that is over: it goes once its file is known to be gone. */
async function settle(id: string): Promise<boolean> {
	const note = join(uploadNotes(), id);
	const text = await readFile(note, 'utf8');
	let left: Note | null = null;
	try {
		left = JSON.parse(text) as Note;
	} catch {
		/* cut off while it was written: it names nothing */
	}
	const known = left?.part === undefined ? EARLIER_NAME : STAGE_NAME;
	const r = left?.tmp && known.test(basename(left.tmp)) ? await removeLeft(left) : 'gone';
	if (r !== 'later') await rm(note, { force: true });
	return r === 'removed';
}
/** Unfinished files of uploads an earlier agent was receiving, or that could not be removed before. */
export async function sweepUploads(): Promise<number> {
	let swept = 0;
	for (const id of await readdir(uploadNotes()).catch(() => [] as string[]))
		if (!uploads.has(id) && (await settle(id).catch(() => false))) swept++;
	return swept;
}
setInterval(() => void sweepUploads(), 10 * 60_000).unref();

defineOp('fs.uploadBegin', async ({ path, size, mode, overwrite }) => {
	if (!overwrite && (await lstat(path).catch(() => null)))
		throw new AgentError('conflict', `${path}: already exists`);
	const dir = dirname(path);
	const dst = await stat(dir).catch((e) => {
		throw fsError(e, dir);
	});
	if (!dst.isDirectory()) throw new AgentError('bad_request', `${dir}: not a directory`);
	const folder = await pinDir(dir).catch((e) => {
		throw fsError(e, dir);
	});
	try {
		return await beginIn(folder, { path, size, mode, overwrite });
	} catch (e) {
		await folder.close().catch(() => undefined);
		throw e;
	}
});

async function beginIn(
	folder: FileHandle,
	{ path, size, mode, overwrite }: OpParams<'fs.uploadBegin'>
) {
	const dir = dirname(path);
	// where the held folder is, without the links on the way: one may lead to a remote disk
	const real = await readlink(held(folder)).catch(() => dir);
	const caches = await uploadCaches([dir, real]);
	const waits = await cachesShort(caches);
	if (waits) throw waits;
	const hold = await holds.ask([dir], size);
	if (isShort(hold)) throw noSpace(hold);
	const id = randomUUID();
	const [stage, file] = await makeStage(folder, id, mode ?? 0o644).catch((e: unknown) => {
		hold.end();
		throw fsError(e, dir);
	});
	const fs = await fileSystemAt(real).catch(() => null);
	uploads.set(id, {
		id,
		path,
		folder,
		stage,
		file,
		size,
		received: 0,
		overwrite: overwrite === true,
		mode,
		hold,
		fills: [dir, ...caches],
		at: Date.now(),
		looked: 0
	});
	try {
		await mkdir(uploadNotes(), { recursive: true, mode: 0o700 });
		const { ino } = await stage.dir.stat();
		const note: Note = { tmp: join(real, stage.name), part: stage.part, ino, fs: fs ?? undefined };
		await writeFile(join(uploadNotes(), id), JSON.stringify(note), { mode: 0o600 });
	} catch (err) {
		log.warn({ err }, 'upload not noted: its file stays if the agent ends meanwhile');
	}
	return { uploadId: id };
}

/** Makes the folder of an upload and the empty file in it; leaves neither when it fails. */
async function makeStage(
	folder: FileHandle,
	id: string,
	mode: number
): Promise<[Stage, FileHandle]> {
	const name = `.atc-upload-${id.slice(0, 8)}`;
	const dir = await makeDirIn(folder, name);
	const part = randomUUID();
	let file: FileHandle | undefined;
	try {
		file = await createIn(dir, part, mode);
		await giveMode(file, mode);
		return [{ name, dir, part, mark: await entryIn(dir, part) }, file];
	} catch (e) {
		await file?.close().catch(() => undefined);
		await rm(held(dir, part), { force: true }).catch(() => undefined);
		await dir.close().catch(() => undefined);
		await rmdir(held(folder, name)).catch(() => undefined);
		throw e;
	}
}

defineOp('fs.uploadChunk', ({ uploadId, data }) =>
	inTurn(uploadId, async (u) => {
		const buf = Buffer.from(data, 'base64');
		if (u.received + buf.length > u.size)
			throw new AgentError('bad_request', 'upload exceeds declared size');
		u.at = Date.now();
		// others write too: the room it was given may be gone by now
		if (u.at - u.looked >= LOOK_MS) {
			u.looked = u.at;
			const full = await belowFloor(u.fills);
			if (full) {
				await letGo(u);
				throw full;
			}
		}
		try {
			// goes on where the last piece ended, and writes all of it
			await u.file.appendFile(buf);
		} catch (e) {
			await letGo(u);
			throw (await belowFloor(u.fills)) ?? fsError(e, u.path);
		}
		u.received += buf.length;
		u.hold.left(u.size - u.received);
		return { received: u.received };
	})
);

/** Some network disks know no such request: they write when the file is closed. */
const unlessNoSync = (e: NodeJS.ErrnoException): void => {
	if (!['EINVAL', 'ENOTSUP', 'ENOSYS', 'EBADF'].includes(e.code ?? '')) throw e;
};

defineOp('fs.uploadEnd', ({ uploadId, abort }) =>
	inTurn(uploadId, async (u) => {
		if (abort || u.received !== u.size) {
			await letGo(u);
			if (abort) return { ok: true as const, size: 0 };
			throw new AgentError('bad_request', `upload incomplete: ${u.received} of ${u.size} bytes`);
		}
		try {
			if (u.overwrite) await likeReplaced(u);
			// "done" is said of a file that a power cut a moment later does not take away again
			await u.file.sync().catch(unlessNoSync);
			// closed first: a network disk says only then that the file did not get there
			await u.file.close();
			await sameAsBegun(u);
			const [from, to] = [held(u.stage.dir, u.stage.part), held(u.folder, basename(u.path))];
			// asked again now, not when the upload began: the name may have been taken meanwhile
			if (u.overwrite) await rename(from, to);
			else await placeNew(from, to, u.path);
			await u.folder.sync().catch(unlessNoSync);
		} catch (e) {
			await letGo(u);
			throw e instanceof AgentError ? e : fsError(e, u.path);
		}
		uploads.delete(uploadId);
		u.hold.end();
		// a folder that did not go keeps its note: the sweep takes it later
		if (await clearStage(u.folder, u.stage))
			await rm(join(uploadNotes(), uploadId), { force: true }).catch(() => undefined);
		await u.folder.close().catch(() => undefined);
		return { ok: true as const, size: u.received };
	})
);

/**
 * The file gets the owner and the mode of the one it replaces: an app could no longer write to its
 * own file, and a file with passwords in it became readable to everyone.
 */
async function likeReplaced(u: Upload): Promise<void> {
	const old = await lstat(held(u.folder, basename(u.path))).catch(() => null);
	if (!old?.isFile()) return;
	const now = await u.file.stat();
	// asked only when it differs: some network disks let nobody change an owner
	if (now.uid !== old.uid || now.gid !== old.gid) await u.file.chown(old.uid, old.gid);
	const mode = u.mode ?? old.mode & 0o7777;
	if ((now.mode & 0o7777) !== mode) await u.file.chmod(mode);
}

/** Nothing is put in place when the unfinished file or the folder is not the one it began with. */
async function sameAsBegun(u: Upload): Promise<void> {
	const changed = (what: string) =>
		new AgentError('conflict', `${what} was replaced while the file was uploaded`);
	if (!(await stillOurs(u.stage).catch(() => false)))
		throw changed(`${u.path}: the unfinished file`);
	const dir = dirname(u.path);
	const [begun, now] = await Promise.all([u.folder.stat(), stat(dir).catch(() => null)]);
	if (!now || !sameFile(now, begun)) throw changed(dir);
}
