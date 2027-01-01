// Asks a disk how much room it has, without letting one that does not answer hold anything else up.
// `statfs` cannot be taken back once it is asked: on a dead network disk it keeps one of Node's few
// file system threads until the disk answers, which may be never. So network disks are asked by a
// process of its own (`stat -f`), which is ended when it takes too long; nothing is asked again while
// its last question is open, and a disk that did not answer is left alone for a while, longer each
// time, or until its late answer comes. The mount table comes from the kernel and never waits for a disk. A local disk can hang as well
// (a broken one, iSCSI): its questions share two threads, whoever finds none free asks by a process.
import { execFile } from 'node:child_process';
import { readFile, realpath, statfs } from 'node:fs/promises';

export type DiskAnswer = {
	blocks: number;
	bavail: number;
	/** With what is kept for root. */
	bfree: number;
	bsize: number;
	/**
	 * File entries (inodes) of the file system and how many are free; zero or missing where it
	 * counts none (btrfs, most network disks).
	 */
	files?: number;
	ffree?: number;
	disk?: string;
};
/**
 * Rejects with ENOENT (or ENOTDIR) for a path that is not there; null when the disk does not answer. `fresh`: not
 * an answer to a question that was asked before this one.
 */
export type DiskAsk = (path: string, fresh?: boolean) => Promise<DiskAnswer | null>;

export type Mount = { point: string; id: string; type: string; source: string };
const unescaped = (field: string) =>
	field.replace(/\\([0-7]{3})/g, (_, o: string) => String.fromCharCode(parseInt(o, 8)));
/** `/proc/self/mountinfo`: mount points (octal escapes decoded), device number, type and source. */
export const parseMounts = (text: string): Mount[] =>
	text.split('\n').flatMap((line) => {
		const f = line.split(' ');
		const [type, source = ''] = f.slice(f.indexOf('-') + 1);
		return f[2] && f[4] && type
			? [{ point: unescaped(f[4]), id: f[2], type, source: unescaped(source) }]
			: [];
	});
/** The mounts at or below `path`: moving or deleting the folder takes them along. */
export const mountsWithin = (points: readonly string[], path: string): string[] =>
	points.filter((p) => p === path || p.startsWith(path === '/' ? '/' : `${path}/`));
/** The mount a path lies on: the deepest, and of two on one place the later one. */
export const mountAt = (mounts: readonly Mount[], path: string): Mount | null =>
	mounts.reduce<Mount | null>(
		(best, m) =>
			(m.point === '/' || path === m.point || path.startsWith(`${m.point}/`)) &&
			(!best || m.point.length >= best.point.length)
				? m
				: best,
		null
	);
/** File systems that wait for another machine. `fuseblk` is a local disk (NTFS). */
const NETWORK = /^(nfs\d?|cifs|smb\d?|smbfs|9p|ceph|glusterfs|afs|davfs|lustre|fuse(\..+)?)$/;
export const isNetwork = (m: Pick<Mount, 'type'>): boolean => NETWORK.test(m.type);

export const ANSWER_MS = 3000;
const REST_MS = 30_000;
const REST_MAX_MS = 600_000;
/** A timer that comes this much too late: this process stood still, which says nothing of the disk. */
const STOOD_MS = 250;
/** An answer of a network disk holds this long: each one costs a process. */
const KEEP_MS = 2000;
/**
 * The mount table is read once for the questions of this long. A running operation looks at each
 * of its paths five times a second, and each look read and parsed the whole of
 * `/proc/self/mountinfo` again: on a server with many containers that is a
 * hundred lines or more per path, all the time a backup or a build runs. A question that wants a
 * fresh answer (the start of an operation) reads it again.
 */
export const TABLE_KEEP_MS = 1000;
/** Local questions on Node's threads at one time, answered soon or never; it has four for everything. */
const THREADS = 2;
/** A disk that works answers in microseconds: no thread by then means that both wait for a dead one. */
const THREAD_WAIT_MS = 250;
/** Local questions asked by a process meanwhile, at most. */
const PROCESSES = 4;

/** The same names as a call that failed: "not there" is told from "cannot say". */
const failure = (err: string, what: string): Error =>
	Object.assign(new Error(err || what), {
		code: /No such file or directory/.test(err)
			? 'ENOENT'
			: /Not a directory/.test(err)
				? 'ENOTDIR'
				: 'EIO'
	});
const asked = (cmd: string, args: string[], ms: number): Promise<string> =>
	new Promise((done, fail) => {
		execFile(
			cmd,
			args,
			{ timeout: ms, killSignal: 'SIGKILL', env: { ...process.env, LC_ALL: 'C' } },
			(e, out, err) => (e ? fail(failure(err, `${cmd} failed`)) : done(out))
		);
	});
/** Where a path really lies, without one of Node's threads. */
const realByProcess = async (path: string, ms: number): Promise<string> =>
	(await asked('realpath', ['-ez', '--', path], ms)).replace(/\0$/, '');

const byProcess = async (path: string, ms: number): Promise<DiskAnswer> => {
	const out = await asked('stat', ['-f', '-c', '%b %a %f %S %c %d', '--', path], ms);
	const [blocks = 0, bavail = 0, bfree = 0, bsize = 0, files = 0, ffree = 0] = out
		.trim()
		.split(' ')
		.map(Number);
	if (!bsize) throw failure('', 'stat failed');
	return { blocks, bavail, bfree, bsize, files, ffree };
};

type Deps = {
	mounts?: () => Promise<Mount[]>;
	real?: (path: string) => Promise<string>;
	local?: (path: string) => Promise<DiskAnswer>;
	remote?: (path: string, ms: number) => Promise<DiskAnswer>;
	/** `real` without a thread; tests that give their own `real` get that one. */
	realAside?: (path: string, ms: number) => Promise<string>;
	answerMs?: number;
	now?: () => number;
};

export function diskAsker({
	mounts = async () => parseMounts(await readFile('/proc/self/mountinfo', 'utf8')),
	real = realpath,
	local = statfs,
	remote = byProcess,
	realAside = real === realpath ? realByProcess : real,
	answerMs = ANSWER_MS,
	now = Date.now
}: Deps = {}): DiskAsk {
	/** `over`: it went on to a network disk, which has a question and a rest of its own. */
	type About = { disk?: string; over?: boolean };
	type Open = About & { answer: Promise<DiskAnswer | null>; late: boolean };
	const open = new Map<string, Open>();
	const resting = new Map<string, { until: number; ms: number }>();
	const kept = new Map<string, { at: number; answer: DiskAnswer }>();
	let table: { at: number; mounts: Promise<Mount[]> } | null = null;
	const tableNow = (fresh?: boolean): Promise<Mount[]> => {
		if (fresh || !table || now() - table.at >= TABLE_KEEP_MS) {
			const mine = { at: now(), mounts: mounts() };
			table = mine;
			// a read that failed is not what the next second is answered from
			mine.mounts.catch(() => {
				if (table === mine) table = null;
			});
		}
		return table.mounts;
	};
	const rest = (key: string) => {
		// paths come from requests: what is over long ago is not kept, and makes no new rest longer
		for (const [k, r] of resting) if (r.until + REST_MAX_MS < now()) resting.delete(k);
		const last = resting.get(key);
		// one question, one rest: its process was ended and its time was up
		if (last && last.until > now()) return;
		const ms = Math.min((last?.ms ?? REST_MS / 2) * 2, REST_MAX_MS);
		resting.set(key, { until: now() + ms, ms });
	};

	const stoodStill = (since: number, ms: number) => performance.now() - since > ms + STOOD_MS;
	const inTime = <T>(answer: Promise<T>): Promise<T | 'late'> => {
		let timer: NodeJS.Timeout | undefined;
		const late = new Promise<'late'>((r) => (timer = setTimeout(() => r('late'), answerMs)));
		return Promise.race([answer, late]).finally(() => clearTimeout(timer));
	};

	/** One question at a time under `key`; whoever asks meanwhile gets the same answer. */
	async function once(
		key: string,
		question: (q: About) => Promise<DiskAnswer | null>,
		fresh = false
	): Promise<DiskAnswer | null> {
		let q = open.get(key);
		if (q && !q.late && fresh) {
			await inTime(q.answer.catch(() => null));
			q = open.get(key);
		}
		if (q?.late || (resting.get(key)?.until ?? 0) > now()) return null;
		if (!q) {
			const about: About = {};
			const mine: Open = Object.assign(about, { answer: question(about), late: false });
			q = mine;
			open.set(key, mine);
			// The first time a late answer ends the rest. A disk that is late again and again rests
			// longer each time, until it answers in time
			const settled = (answered: boolean) => {
				open.delete(key);
				const r = resting.get(key);
				if (answered && r?.ms === REST_MS) r.until = now();
			};
			mine.answer.then(
				(a) => settled(a !== null),
				(e: NodeJS.ErrnoException) => settled(e.code === 'ENOENT' || e.code === 'ENOTDIR')
			);
		}
		const since = performance.now();
		const answer = await inTime(q.answer);
		if (answer !== 'late') {
			if (answer) resting.delete(key);
			return answer;
		}
		if (!q.late && !q.over && !stoodStill(since, answerMs)) rest(key);
		q.late = true;
		return null;
	}

	let threads = 0;
	let processes = 0;
	const waiting = new Set<() => void>();
	/** False when none got free in time. Counted from the first moment, not once a question is late. */
	const thread = (): Promise<boolean> => {
		if (threads < THREADS) {
			threads++;
			return Promise.resolve(true);
		}
		return new Promise((done) => {
			const mine = () => {
				clearTimeout(timer);
				done(true);
			};
			const timer = setTimeout(() => {
				waiting.delete(mine);
				done(false);
			}, THREAD_WAIT_MS);
			waiting.add(mine);
		});
	};
	const freeThread = () => {
		const [next] = waiting;
		if (next) {
			waiting.delete(next);
			next();
		} else threads--;
	};

	async function overNetwork(m: Mount, fresh?: boolean): Promise<DiskAnswer | null> {
		const last = fresh ? null : kept.get(m.point);
		if (last && now() - last.at < KEEP_MS) return last.answer;
		// asked by its own top: every path on it has the same room
		const key = `there ${m.point}`;
		const ms = answerMs * 0.9;
		const answer = await once(
			key,
			() => {
				const since = performance.now();
				return remote(m.point, ms).catch(() => {
					if (!stoodStill(since, ms)) rest(key);
					return null;
				});
			},
			fresh
		);
		if (!answer) return null;
		const named = { ...answer, disk: m.id };
		// the answer of a disk that is not mounted any more is not asked for again: it goes here
		for (const [point, k] of kept) if (now() - k.at >= KEEP_MS) kept.delete(point);
		kept.set(m.point, { at: now(), answer: named });
		return named;
	}

	return async (path, fresh) => {
		const table = await tableNow(fresh);
		const named = mountAt(table, path);
		if (named && isNetwork(named)) return overNetwork(named, fresh);
		// it does not answer for another path of it
		if (named && [...open.values()].some((q) => q.late && q.disk === named.id)) return null;
		// a link may lead to another disk, a dead one included
		const question = async (about: About): Promise<DiskAnswer | null> => {
			if (!(await thread())) {
				if (processes >= PROCESSES) return null;
				processes++;
				// The disk is named after where the path leads, as below: a link to another disk was
				// measured there and held under the name of its own
				try {
					const at = await realAside(path, answerMs * 0.45);
					const there = mountAt(table, at);
					if (!there || !isNetwork(there)) {
						about.disk = there?.id;
						return { ...(await remote(at, answerMs * 0.45)), ...(there ? { disk: there.id } : {}) };
					}
					about.over = true;
					return await overNetwork(there, fresh);
				} finally {
					processes--;
				}
			}
			let m: Mount | null;
			try {
				const at = await real(path);
				m = mountAt(table, at);
				if (!m || !isNetwork(m)) {
					about.disk = m?.id;
					return { ...pick(await local(at)), ...(m ? { disk: m.id } : {}) };
				}
			} finally {
				freeThread();
			}
			about.over = true;
			return overNetwork(m, fresh);
		};
		return once(`here ${path}`, question, fresh);
	};
}
/**
 * What `statfs` says without the rest of it. Review 2026-12-25: the file entries were left out here,
 * so the guard never saw a local disk run out of them.
 */
const pick = ({ blocks, bavail, bfree, bsize, files, ffree }: DiskAnswer): DiskAnswer => ({
	blocks,
	bavail,
	bfree,
	bsize,
	files,
	ffree
});

/** The one of this process. */
export const askDisk: DiskAsk = diskAsker();
