// What the agent was in the middle of writing when it ended: a copy to another disk, a database
// being put back. Only the agent's memory knew that the thing was not whole; after a restart half
// a copy looked like a whole folder, and nothing removed it. Audit 2026-12-23: only uploads left a
// note. Here every long write leaves one, with the very object it made (path and file number), and
// the start of the agent removes what the notes name, nothing else: a file somebody put under the
// same name since is another file and stays.
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { askDisk, type DiskAsk } from '../../src/lib/shared/node/disk-ask.ts';
import { log } from './log.ts';

const notes = () => process.env.ATC_HALF_NOTES ?? '/var/cache/atc-server/half-work';
type Note = {
	path: string;
	ino: number;
	dev: number;
	/** A disk gives the number of a file that is gone to the next one made: when it was made too. */
	born: number;
	folder: boolean;
	dirDev: number;
	at: number;
	what: string;
};
/** How long a note waits for a disk that is not there. */
const NOTE_KEPT_MS = 30 * 24 * 3_600_000;

/**
 * Says that `path`, just made, is not whole yet. The answer takes that back: called when the work
 * is done, and when it failed and cleaned up after itself. A note that cannot be written only means
 * that nothing is swept: the work goes on.
 */
export async function noteHalf(path: string, what: string): Promise<() => Promise<void>> {
	const file = join(notes(), randomUUID());
	try {
		const st = await lstat(path);
		// without links on the way: they may lead elsewhere by the time the note is read
		const real = join(await realpath(dirname(path)), basename(path));
		await mkdir(notes(), { recursive: true, mode: 0o700 });
		const note: Note = {
			path: real,
			ino: st.ino,
			dev: st.dev,
			born: st.birthtimeMs,
			folder: st.isDirectory(),
			dirDev: (await lstat(dirname(real))).dev,
			at: Date.now(),
			what
		};
		await writeFile(file, JSON.stringify(note), { mode: 0o600 });
	} catch (err) {
		log.warn({ err, path }, 'unfinished work not noted: it stays if the agent ends meanwhile');
		return () => Promise.resolve();
	}
	return () => rm(file, { force: true }).catch(() => undefined);
}

/**
 * Agent start: removes what the notes of an agent that ended name, when it is still the object that
 * was noted. A disk that does not answer or is not mounted keeps its note for the next start.
 */
export async function sweepHalf(ask: DiskAsk = askDisk): Promise<string[]> {
	const removed: string[] = [];
	for (const id of await readdir(notes()).catch(() => [] as string[])) {
		const file = join(notes(), id);
		let note: Note;
		try {
			note = JSON.parse(await readFile(file, 'utf8')) as Note;
			if (typeof note.path !== 'string' || typeof note.ino !== 'number')
				throw new Error('not a note');
		} catch {
			// cut off while it was written: it names nothing
			await rm(file, { force: true }).catch(() => undefined);
			continue;
		}
		// asked first: a disk that does not answer is not touched
		if ((await ask(dirname(note.path)).catch(() => undefined)) === null) continue;
		// a disk that is not mounted shows another folder in its place, or none: the note waits for
		// it, but not for ever
		const folder = await lstat(dirname(note.path)).catch(() => null);
		if (folder?.dev !== note.dirDev) {
			if (Date.now() - note.at > NOTE_KEPT_MS)
				await rm(file, { force: true }).catch(() => undefined);
			continue;
		}
		const st = await lstat(note.path).catch(() => null);
		const same =
			st !== null &&
			st.ino === note.ino &&
			st.dev === note.dev &&
			st.birthtimeMs === note.born &&
			st.isDirectory() === note.folder;
		if (same) {
			const gone = await rm(note.path, { recursive: true, force: true }).then(
				() => true,
				(err: unknown) => (log.warn({ err, path: note.path }, 'unfinished work not removed'), false)
			);
			if (!gone) continue;
			removed.push(note.path);
		}
		await rm(file, { force: true }).catch(() => undefined);
	}
	return removed;
}
