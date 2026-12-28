// The logs of requests, by age. Caddy turns a file over by its size alone (by time only since 2.11,
// and only when something is written): the file of a quiet site never got there, and addresses of
// visitors stayed for years where the panel says two weeks. Once a night every file with a record
// older than a day is copied aside under the name Caddy gives its own copies, and emptied in place:
// Caddy goes on writing to it. Copies past their time go.
import { constants } from 'node:fs';
import { open, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { errMessage } from '../../../src/lib/shared/error-message.ts';
import { oneAtATime } from '../one-at-a-time.ts';
import { createIn, held, pinDir } from '../pinned.ts';
import { CADDY_LOG_DIR, maskFindings } from './caddy-access.ts';
import { defineOp } from './registry.ts';

const DAY_MS = 86_400_000;
/** A copy holds the records of a day before it was made, and the next look is a day away. */
const KEEP_MS = 12 * DAY_MS;
const MB = 1024 * 1024;
/** What the copies of one file may take together, as Caddy's own limits come to (caddy/config.ts). */
const roomFor = (name: string): number =>
	name === 'access' ? 250 * MB : name === 'waf' ? 15 * MB : 100 * MB;

const LIVE = /^(site-.+|access|waf)\.log$/;
const COPY =
	/^(site-.+|access|waf)-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})\.(\d{3})(?:-[a-z]+)?\.log(?:\.gz)?$/;
const CHUNK = 256 * 1024;

/** When a copy was made, from its name; null for another file. */
function copyOf(file: string): { name: string; at: number } | null {
	const m = COPY.exec(file);
	const at = m ? Date.parse(`${m[2]}T${m[3]}:${m[4]}:${m[5]}.${m[6]}Z`) : NaN;
	return m?.[1] && !Number.isNaN(at) ? { name: m[1], at } : null;
}

/** The time of the first record from `text`; null when it is none. */
function firstTime(text: string): number | null {
	const ts = /"ts":(\d+(?:\.\d+)?)/.exec(text.split('\n', 1)[0] ?? '')?.[1];
	return ts === undefined ? null : Number(ts) * 1000;
}

/** Copies what is in the file aside and empties it, when its first record is old enough. */
async function turnOver(dir: { fd: number }, file: string, now: Date): Promise<boolean> {
	const f = await open(
		held(dir, file),
		constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK
	);
	try {
		const s = await f.stat();
		if (!s.isFile() || s.nlink !== 1) throw new Error('not a plain file');
		const buf = Buffer.alloc(CHUNK);
		let at = 0;
		// a file that was emptied while Caddy wrote to it begins with a hole
		let part = buf.subarray(0, 0);
		for (;;) {
			const { bytesRead } = await f.read(buf, 0, CHUNK, at);
			if (bytesRead === 0) return false;
			const from = buf.subarray(0, bytesRead).findIndex((b) => b !== 0);
			if (from >= 0) {
				at += from;
				part = buf.subarray(from, bytesRead);
				break;
			}
			at += bytesRead;
		}
		const first = firstTime(part.toString('utf8'));
		// what no time can be read from is as old as the file may be: it goes with the rest
		if (first !== null && now.getTime() - first < DAY_MS) return false;
		const stamp = now.toISOString().slice(0, 23).replaceAll(':', '-');
		const name = `${file.slice(0, -'.log'.length)}-${stamp}-age.log`;
		const copy = await createIn(dir, name, 0o600);
		try {
			await copy.chown(s.uid, s.gid);
			for (;;) {
				const { bytesRead } = await f.read(buf, 0, CHUNK, at);
				if (bytesRead === 0) break;
				await copy.writeFile(buf.subarray(0, bytesRead));
				at += bytesRead;
			}
			await copy.sync();
		} catch (err) {
			await rm(held(dir, name), { force: true });
			throw err;
		} finally {
			await copy.close();
		}
		await f.truncate(0);
		return true;
	} finally {
		await f.close();
	}
}

export async function ageLogs(
	folder = CADDY_LOG_DIR,
	now = new Date()
): Promise<{ turned: number; removed: number; failed: string[] }> {
	const out = { turned: 0, removed: 0, failed: [] as string[] };
	const dir = await pinDir(folder).catch((err: NodeJS.ErrnoException) => {
		if (err.code === 'ENOENT') return null;
		throw err;
	});
	if (!dir) return out;
	const tell = (file: string, err: unknown): void => {
		// Caddy turned it over or removed it meanwhile
		if ((err as NodeJS.ErrnoException).code !== 'ENOENT')
			out.failed.push(`${join(folder, file)}: ${errMessage(err)}`);
	};
	try {
		for (const file of (await readdir(held(dir))).filter((n) => LIVE.test(n) && !COPY.test(n)))
			await turnOver(dir, file, now).then(
				(done) => void (out.turned += Number(done)),
				(err: unknown) => tell(file, err)
			);
		const copies = (await readdir(held(dir)))
			.flatMap((file) => {
				const of = copyOf(file);
				return of ? [{ file, ...of }] : [];
			})
			.sort((a, b) => b.at - a.at);
		const used = new Map<string, number>();
		for (const { file, name, at } of copies)
			try {
				const size = (used.get(name) ?? 0) + (await stat(held(dir, file))).size;
				used.set(name, size);
				if (now.getTime() - at < KEEP_MS && size <= roomFor(name)) continue;
				await rm(held(dir, file));
				out.removed++;
			} catch (err) {
				tell(file, err);
			}
	} finally {
		await dir.close();
	}
	return out;
}

// not beside the clearing of a site's log: what was just copied aside would be left
defineOp('caddy.logs.age', () =>
	oneAtATime('caddy.access.clear', async () => {
		const done = await ageLogs();
		// what was written between a change of the build of Caddy and the config made for it
		await maskFindings();
		return done;
	})
);
