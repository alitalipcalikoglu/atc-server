// Whether the programs that listen on a TCP port of this server are those of a pm2 process, from the
// kernel's own tables: the port of an app may be held by anybody else, under the same account too.
import { readdir, readFile, readlink } from 'node:fs/promises';
import { defineOp } from './registry.ts';
import { pidsOf } from './pm2.ts';

const LISTEN = '0A';
export type Socket = { uid: number; inode: string };
/** The sockets that listen on the port, out of /proc/net/tcp and tcp6. */
export const listenersIn = (table: string, port: number): Socket[] =>
	table
		.split('\n')
		.slice(1)
		.map((l) => l.trim().split(/\s+/))
		.filter((f) => f[3] === LISTEN && parseInt(f[1]?.split(':')[1] ?? '', 16) === port)
		.map((f) => ({ uid: Number(f[7]), inode: f[9] ?? '' }));

export const nameOf = (passwd: string, uid: number): string =>
	passwd
		.split('\n')
		.map((l) => l.split(':'))
		.find((f) => f[2] === String(uid))?.[0] ?? String(uid);

/** The processes and all they started, by the parent of each process. */
export function withChildren(roots: readonly number[], parents: ReadonlyMap<number, number>) {
	const all = new Set(roots);
	for (let before = -1; before !== all.size;) {
		before = all.size;
		for (const [pid, parent] of parents) if (all.has(parent)) all.add(pid);
	}
	return all;
}

/** `ppid` of `/proc/<pid>/stat`: after the name, which may hold spaces and brackets. */
export const parentIn = (stat: string): number =>
	Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);

async function parentsNow(): Promise<Map<number, number>> {
	const pids = (await readdir('/proc')).filter((n) => /^\d+$/.test(n));
	const parents = new Map<number, number>();
	for (const pid of pids) {
		// one that ended meanwhile is nobody's parent
		const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => null);
		if (stat) parents.set(Number(pid), parentIn(stat));
	}
	return parents;
}

/** The sockets the processes hold open. */
async function socketsOf(pids: Iterable<number>): Promise<Set<string>> {
	const held = new Set<string>();
	for (const pid of pids)
		for (const fd of await readdir(`/proc/${pid}/fd`).catch(() => [])) {
			const inode = /^socket:\[(\d+)\]$/.exec(
				await readlink(`/proc/${pid}/fd/${fd}`).catch(() => '')
			)?.[1];
			if (inode) held.add(inode);
		}
	return held;
}

type Read = (path: string) => Promise<string>;
/** Throws when a table cannot be read: what it holds is not known then. A kernel without IPv6 has no tcp6. */
export async function listenersOn(
	port: number,
	read: Read = (path) => readFile(path, 'utf8')
): Promise<Socket[]> {
	const v4 = await read('/proc/net/tcp');
	const v6 = await read('/proc/net/tcp6').catch((e: NodeJS.ErrnoException) => {
		if (e.code === 'ENOENT') return '';
		throw e;
	});
	return [...listenersIn(v4, port), ...listenersIn(v6, port)];
}

/** How many sockets listen, and the accounts of those none of the processes (or their children) holds. */
export async function strangersOn(port: number, roots: readonly number[]) {
	const sockets = await listenersOn(port);
	if (!sockets.length) return { listening: 0, strangers: [] };
	const own = await socketsOf(withChildren(roots, await parentsNow()));
	const passwd = await readFile('/etc/passwd', 'utf8').catch(() => '');
	const others = sockets.filter((s) => !own.has(s.inode)).map((s) => nameOf(passwd, s.uid));
	return { listening: sockets.length, strangers: [...new Set(others)] };
}

defineOp('net.listener', async ({ port, names }) => strangersOn(port, await pidsOf(names)));
