// Whose program listens on a TCP port of this server, from the kernel's own tables.
import { readFile } from 'node:fs/promises';
import { defineOp } from './registry.ts';

const LISTEN = '0A';
/** The user ids of the sockets that listen on the port, out of /proc/net/tcp and tcp6. */
export const listenerUids = (table: string, port: number): number[] =>
	table
		.split('\n')
		.slice(1)
		.map((l) => l.trim().split(/\s+/))
		.filter((f) => f[3] === LISTEN && parseInt(f[1]?.split(':')[1] ?? '', 16) === port)
		.map((f) => Number(f[7]));

export const nameOf = (passwd: string, uid: number): string =>
	passwd
		.split('\n')
		.map((l) => l.split(':'))
		.find((f) => f[2] === String(uid))?.[0] ?? String(uid);

defineOp('net.listener', async ({ port }) => {
	const read = (path: string) => readFile(path, 'utf8').catch(() => '');
	const [v4, v6] = await Promise.all([read('/proc/net/tcp'), read('/proc/net/tcp6')]);
	const passwd = await read('/etc/passwd');
	const uids = new Set([...listenerUids(v4, port), ...listenerUids(v6, port)]);
	return { users: [...uids].map((uid) => nameOf(passwd, uid)) };
});
