// Asks a disk how much room it has, without letting one that does not answer hold anything else up.
// `statfs` cannot be taken back once it is asked: on a dead network disk it keeps one of Node's few
// file system threads until the disk answers, which may be never. So network disks are asked by a
// process of its own (`stat -f`), which is ended when it takes too long; nothing is asked again while
// its last question is open, and a disk that did not answer is left alone for a while, longer each
// time. The mount table comes from the kernel and never waits for a disk.
import { execFile } from 'node:child_process';
import { readFile, realpath, statfs } from 'node:fs/promises';

export type DiskAnswer = {
	blocks: number;
	bavail: number;
	/** With what is kept for root. */
	bfree: number;
	bsize: number;
	disk?: string;
};
/** Rejects with ENOENT for a path that is not there; null when the disk does not answer. */
export type DiskAsk = (path: string) => Promise<DiskAnswer | null>;

export type Mount = { point: string; id: string; type: string };
/** `/proc/self/mountinfo`: mount points (octal escapes decoded), device number and type. */
export const parseMounts = (text: string): Mount[] =>
	text.split('\n').flatMap((line) => {
		const f = line.split(' ');
		const type = f[f.indexOf('-') + 1];
		return f[2] && f[4] && type
			? [
					{
						point: f[4].replace(/\\([0-7]{3})/g, (_, o: string) =>
							String.fromCharCode(parseInt(o, 8))
						),
						id: f[2],
						type
					}
				]
			: [];
	});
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
export const isNetwork = (m: Mount): boolean => NETWORK.test(m.type);

export const ANSWER_MS = 3000;
const REST_MS = 30_000;
const REST_MAX_MS = 600_000;
/** An answer of a network disk holds this long: each one costs a process. */
const KEEP_MS = 2000;
/** Open questions on threads of our own, at most; Node has four of them for everything. */
const OPEN_MAX = 2;

const byProcess = (path: string, ms: number): Promise<DiskAnswer> =>
	new Promise((done, fail) => {
		execFile(
			'stat',
			['-f', '-c', '%b %a %f %S', '--', path],
			{ timeout: ms, killSignal: 'SIGKILL', env: { ...process.env, LC_ALL: 'C' } },
			(e, out, err) => {
				const [blocks = 0, bavail = 0, bfree = 0, bsize = 0] = out.trim().split(' ').map(Number);
				if (!e && bsize) done({ blocks: blocks, bavail: bavail, bfree: bfree, bsize });
				else fail(new Error(err || 'stat failed'));
			}
		);
	});

type Deps = {
	mounts?: () => Promise<Mount[]>;
	real?: (path: string) => Promise<string>;
	local?: (path: string) => Promise<DiskAnswer>;
	remote?: (path: string, ms: number) => Promise<DiskAnswer>;
	answerMs?: number;
	now?: () => number;
};

export function diskAsker({
	mounts = async () => parseMounts(await readFile('/proc/self/mountinfo', 'utf8')),
	real = realpath,
	local = statfs,
	remote = byProcess,
	answerMs = ANSWER_MS,
	now = Date.now
}: Deps = {}): DiskAsk {
	type Open = { answer: Promise<DiskAnswer | null>; late: boolean };
	const open = new Map<string, Open>();
	const resting = new Map<string, { until: number; ms: number }>();
	const kept = new Map<string, { at: number; answer: DiskAnswer }>();
	const rest = (key: string) => {
		const ms = Math.min((resting.get(key)?.ms ?? REST_MS / 2) * 2, REST_MAX_MS);
		// paths come from requests: what is over long ago is not kept
		for (const [k, r] of resting) if (r.until + REST_MAX_MS < now()) resting.delete(k);
		resting.set(key, { until: now() + ms, ms });
	};

	/** One question at a time under `key`; whoever asks meanwhile gets the same answer. */
	async function once(
		key: string,
		question: () => Promise<DiskAnswer | null>
	): Promise<DiskAnswer | null> {
		let q = open.get(key);
		if (q?.late || (resting.get(key)?.until ?? 0) > now()) return null;
		if (!q) {
			const mine: Open = { answer: question(), late: false };
			q = mine;
			open.set(key, mine);
			const settled = () => void open.delete(key);
			mine.answer.then(settled, settled);
		}
		let timer: NodeJS.Timeout | undefined;
		const late = new Promise<'late'>((r) => (timer = setTimeout(() => r('late'), answerMs)));
		const answer = await Promise.race([q.answer, late]).finally(() => clearTimeout(timer));
		if (answer !== 'late') {
			if (answer) resting.delete(key);
			return answer;
		}
		if (!q.late) rest(key);
		q.late = true;
		return null;
	}
	const stuck = () => [...open].filter(([k, q]) => q.late && k.startsWith('here ')).length;

	async function overNetwork(m: Mount): Promise<DiskAnswer | null> {
		const last = kept.get(m.point);
		if (last && now() - last.at < KEEP_MS) return last.answer;
		// asked by its own top: every path on it has the same room
		const key = `there ${m.point}`;
		const answer = await once(key, () =>
			remote(m.point, answerMs * 0.9).catch(() => (rest(key), null))
		);
		if (!answer) return null;
		const named = { ...answer, disk: m.id };
		kept.set(m.point, { at: now(), answer: named });
		return named;
	}

	return async (path) => {
		const table = await mounts();
		const named = mountAt(table, path);
		if (named && isNetwork(named)) return overNetwork(named);
		if (stuck() >= OPEN_MAX) return null;
		// a link may lead to another disk, a dead one included
		return once(`here ${path}`, async () => {
			const at = await real(path);
			const m = mountAt(table, at);
			if (m && isNetwork(m)) return overNetwork(m);
			return { ...pick(await local(at)), ...(m ? { disk: m.id } : {}) };
		});
	};
}
const pick = ({ blocks, bavail, bfree, bsize }: DiskAnswer): DiskAnswer => ({
	blocks,
	bavail,
	bfree,
	bsize
});

/** The one of this process. */
export const askDisk: DiskAsk = diskAsker();
