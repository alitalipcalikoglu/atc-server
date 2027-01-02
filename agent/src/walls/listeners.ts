// Who listens on this server, and which of it an app may not reach. What nobody listens on is not
// refused here: nothing answers there, and an app that opens a port of its own a moment later must
// reach it at once.
import { readFile } from 'node:fs/promises';
import { parseRange, rangeText } from '../../../src/lib/shared/walls.ts';
import type { Published } from './places.ts';

export type Proto = 'tcp' | 'udp';
/** `address`: null for one that listens on every address of its family. */
export type Listener = {
	v6: boolean;
	address: string | null;
	port: number;
	proto: Proto;
	uid: number;
};
export type Closed = Omit<Listener, 'uid'>;

/** UDP knows no listening: a port from here on is the near end of somebody's question. */
export const EPHEMERAL = 32_768;

/** An IPv6 address has many spellings: Docker says `::1`, /proc all of its digits. */
const oneForm = (address: string): string => {
	const range = parseRange(address);
	return range ? rangeText(range) : address;
};

/** The bytes of an address as /proc tells them: words of four, each the other way round. */
function addressOf(hex: string): string {
	const bytes = (hex.match(/.{8}/g) ?? []).flatMap((word) => (word.match(/../g) ?? []).reverse());
	if (bytes.length === 4) return bytes.map((b) => parseInt(b, 16)).join('.');
	const groups = Array.from({ length: 8 }, (_, i) => `${bytes[i * 2]}${bytes[i * 2 + 1]}`);
	return oneForm(groups.join(':'));
}

/** `::ffff:` in front of an IPv4 address: what is sent there is an IPv4 packet. */
const MAPPED = `${'0'.repeat(16)}FFFF0000`;

/** The listening sockets in the text of /proc/net/tcp, tcp6, udp or udp6. */
export function listenersIn(text: string, proto: Proto): Listener[] {
	const state = proto === 'tcp' ? '0A' : '07';
	return text
		.split('\n')
		.slice(1)
		.flatMap((line) => {
			// a busy server has tens of thousands of connections here, and this is read every ten seconds
			if (!line.includes(` ${state} `)) return [];
			const [, local = '', , st, , , , uid] = line.trim().split(/\s+/);
			const [hex = '', portHex = ''] = local.split(':');
			const port = parseInt(portHex, 16);
			if (st !== state || !port || (proto === 'udp' && port >= EPHEMERAL)) return [];
			const own = hex.startsWith(MAPPED) ? hex.slice(MAPPED.length) : hex;
			const address = /^0+$/.test(own) ? null : addressOf(own);
			return [{ v6: own.length === 32, address, port, proto, uid: Number(uid) }];
		});
}

export async function readListeners(proc = '/proc'): Promise<Listener[]> {
	const read = async (file: string, proto: Proto) =>
		listenersIn(await readFile(`${proc}/net/${file}`, 'utf8').catch(() => ''), proto);
	return (
		await Promise.all([
			read('tcp', 'tcp'),
			read('tcp6', 'tcp'),
			read('udp', 'udp'),
			read('udp6', 'udp')
		])
	).flat();
}

const key = (c: Closed): string => `${c.proto} ${c.v6} ${c.address ?? '*'} ${c.port}`;

/**
 * What the account `uid` may not reach of what listens on the server: everything of others but what
 * it was given. A port a container publishes to every address is open to the whole internet and
 * stays so; one on 127.0.0.1 belongs to its container, whether or not a program of Docker listens.
 */
export function closedTo(
	uid: number,
	listeners: readonly Listener[],
	published: readonly Published[],
	given: { ports: readonly number[]; isGiven: (p: Published) => boolean }
): Closed[] {
	const picked = new Set(given.ports);
	// the very place that is public or given: another program may have the same number elsewhere
	const open = (c: Closed): boolean =>
		picked.has(c.port) ||
		published.some(
			(p) =>
				p.port === c.port &&
				p.proto === c.proto &&
				(p.address && oneForm(p.address)) === c.address &&
				(p.address === null || given.isGiven(p))
		);
	const own = listeners.filter((l) => l.uid === uid);
	const closed = new Map<string, Closed>();
	const close = (c: Closed): void => {
		if (!open(c)) closed.set(key(c), c);
	};
	for (const { uid: owner, ...l } of listeners) {
		if (owner === uid) continue;
		close(l);
		// one on every IPv6 address takes IPv4 as well, unless the app itself has the port there
		if (l.v6 && l.address === null) {
			const mine = own.some((o) => !o.v6 && o.port === l.port && o.proto === l.proto);
			if (!mine) close({ ...l, v6: false });
		}
	}
	for (const { address, port, proto } of published)
		if (address !== null)
			close({ v6: address.includes(':'), address: oneForm(address), port, proto });
	return [...closed.values()].sort((a, b) => a.port - b.port || key(a).localeCompare(key(b)));
}
