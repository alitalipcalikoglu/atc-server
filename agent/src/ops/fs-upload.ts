// Uploads: the pieces arrive as separate requests, so what is under way is kept here.
import { randomUUID } from 'node:crypto';
import { createWriteStream, type WriteStream } from 'node:fs';
import {
	lstat,
	mkdir,
	readdir,
	readFile,
	realpath,
	rename,
	rm,
	stat,
	writeFile
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { type Hold, isShort } from '../../../src/lib/shared/disk-room.ts';
import { askDisk, isNetwork } from '../../../src/lib/shared/node/disk-ask.ts';
import { belowFloor, cachesShort, holds, LOOK_MS, noSpace, uploadCaches } from '../disk-guard.ts';
import { fsError } from '../fs-error.ts';
import { log } from '../log.ts';
import { type FileSystem, fileSystemAt, sameFileSystem } from '../mounts.ts';
import { placeNew } from './fs-write.ts';
import { defineOp } from './registry.ts';

type Upload = {
	id: string;
	path: string;
	tmp: string;
	size: number;
	received: number;
	stream: WriteStream;
	mode?: number;
	/** Whether the one who uploads agreed to replace what has the name. */
	overwrite: boolean;
	/** The room promised to it: what has not arrived yet. */
	hold: Hold;
	/**
	 * The disks it fills: its folder's, and for a remote disk the one where files wait until they
	 * are uploaded (review 2026-12-25: a slow link let an upload fill the system disk).
	 */
	fills: string[];
	/** When its last piece came. */
	at: number;
	/** When its disk was looked at last. */
	looked: number;
};
const uploads = new Map<string, Upload>();
/** Nobody sends any more: the browser went away with the panel. A slow one sends every few seconds. */
export const UPLOAD_IDLE_MS = 30 * 60_000;
const UPLOAD_NAME = /^\..+\.atc-upload-[0-9a-f]{8}$/;
/**
 * One file for each upload that runs: this agent's memory is all that knows of its unfinished file,
 * and an agent that ends leaves that where it is. Root's own folder.
 */
const uploadNotes = () => process.env.ATC_UPLOAD_NOTES ?? '/var/cache/atc-server/uploads';

async function letGo(u: Upload): Promise<void> {
	uploads.delete(u.id);
	u.hold.end();
	await new Promise<void>((done) => {
		if (u.stream.closed) return done();
		u.stream.once('close', () => done());
		u.stream.destroy();
	});
	await rm(u.tmp, { force: true }).catch(() => undefined);
	// what could not be removed now is tried again later: its note stays
	await settle(u.id).catch(() => false);
}
export async function dropIdleUploads(now = Date.now()): Promise<void> {
	for (const u of [...uploads.values()]) if (now - u.at > UPLOAD_IDLE_MS) await letGo(u);
}
setInterval(() => void dropIdleUploads(), 60_000).unref();

type Note = { tmp: string; ino: number; fs?: FileSystem };
/**
 * Removes the unfinished file a note tells of. `later`: nobody can say yet. A disk that is not mounted
 * shows an empty folder in its place, so "not there" counts only on the file system it was made on.
 */
async function removeLeft({ tmp, ino, fs }: Note): Promise<'removed' | 'gone' | 'later'> {
	const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';
	const dir = dirname(tmp);
	const here = await fileSystemAt(dir);
	if (fs && !sameFileSystem(fs, here)) return 'later';
	try {
		// asked first: a disk that does not answer is not touched
		if (!(await askDisk(dir, true))) return 'later';
		const st = await lstat(tmp);
		// only the very file that was made here; some network disks number their files anew each time
		const network = fs && isNetwork(fs);
		if (!st.isFile() || (!network && st.ino !== ino)) return 'gone';
		await rm(tmp);
		return 'removed';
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
	const r = left?.tmp && UPLOAD_NAME.test(basename(left.tmp)) ? await removeLeft(left) : 'gone';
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
	// a link may lead to a remote disk
	const caches = await uploadCaches([dir, await realpath(dir).catch(() => dir)]);
	const waits = await cachesShort(caches);
	if (waits) throw waits;
	const hold = await holds.ask([dir], size);
	if (isShort(hold)) throw noSpace(hold);
	const id = randomUUID();
	const tmp = join(dir, `.${basename(path)}.atc-upload-${id.slice(0, 8)}`);
	const stream = createWriteStream(tmp, { flags: 'wx', mode: mode ?? 0o644 });
	try {
		await new Promise<void>((res, rej) => stream.once('open', () => res()).once('error', rej));
	} catch (e) {
		hold.end();
		throw fsError(e, tmp);
	}
	// a write that fails is told to the piece that wrote
	stream.on('error', () => undefined);
	const u = {
		id,
		path,
		tmp,
		size,
		received: 0,
		stream,
		mode,
		overwrite: overwrite === true,
		hold,
		fills: [dir, ...caches],
		at: Date.now(),
		looked: 0
	};
	uploads.set(id, u);
	try {
		await mkdir(uploadNotes(), { recursive: true, mode: 0o700 });
		const { ino } = await lstat(tmp);
		// without links on the way: they may lead elsewhere by then
		const real = await realpath(dir);
		const note: Note = {
			tmp: join(real, basename(tmp)),
			ino,
			fs: (await fileSystemAt(real)) ?? undefined
		};
		await writeFile(join(uploadNotes(), id), JSON.stringify(note), { mode: 0o600 });
	} catch (err) {
		log.warn({ err }, 'upload not noted: its file stays if the agent ends meanwhile');
	}
	return { uploadId: id };
});

defineOp('fs.uploadChunk', async ({ uploadId, data }) => {
	const u = uploads.get(uploadId);
	if (!u) throw new AgentError('not_found', 'upload not found');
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
		await new Promise<void>((res, rej) => u.stream.write(buf, (e) => (e ? rej(e) : res())));
	} catch (e) {
		await letGo(u);
		throw (await belowFloor(u.fills)) ?? fsError(e, u.path);
	}
	u.received += buf.length;
	u.hold.left(u.size - u.received);
	return { received: u.received };
});

defineOp('fs.uploadEnd', async ({ uploadId, abort }) => {
	const u = uploads.get(uploadId);
	if (!u) throw new AgentError('not_found', 'upload not found');
	if (abort || u.received !== u.size) {
		await letGo(u);
		if (abort) return { ok: true as const, size: 0 };
		throw new AgentError('bad_request', `upload incomplete: ${u.received} of ${u.size} bytes`);
	}
	try {
		await new Promise<void>((res, rej) => u.stream.end((e?: Error | null) => (e ? rej(e) : res())));
		// asked again now, not when the upload began: the name may have been taken meanwhile
		if (u.overwrite) await rename(u.tmp, u.path);
		else await placeNew(u.tmp, u.path);
	} catch (e) {
		await letGo(u);
		throw e instanceof AgentError ? e : fsError(e, u.path);
	}
	uploads.delete(uploadId);
	u.hold.end();
	await rm(join(uploadNotes(), uploadId), { force: true }).catch(() => undefined);
	return { ok: true as const, size: u.received };
});
