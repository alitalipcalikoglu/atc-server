// E2E stand-in for the DNS provider: one zone, `example.test`, kept in memory for the process. A
// token `bad` is refused like an invalid Cloudflare token; any other works. One that starts with
// `second` is of another account, with the zone `second.test`.
import { randomUUID } from 'node:crypto';
import { DnsError, type DnsProvider, type DnsRecord } from './types.js';

const zoneOfToken = (token: string) => {
	const name = token.startsWith('second') ? 'second.test' : 'example.test';
	return { id: `zone-${name.replace('.', '-')}`, name };
};
const store: DnsRecord[] = [];

/** Every fake record (tests and the ACME stand-in read it). */
export const fakeRecords = (): readonly DnsRecord[] => store;

/** The names of every purge asked for, in order. */
export const purged: string[][] = [];

export function fakeDns(token: string): DnsProvider {
	const ZONE = zoneOfToken(token);
	const check = () => {
		if (token === 'bad') throw new DnsError('Invalid API Token');
	};
	const inZone = (name: string) => {
		const n = name.toLowerCase();
		if (n !== ZONE.name && !n.endsWith(`.${ZONE.name}`))
			throw new DnsError('Record is not in the zone');
		return n;
	};
	return {
		zones() {
			check();
			return Promise.resolve([ZONE]);
		},
		records(_zone, name) {
			check();
			return Promise.resolve(
				store.filter((r) => r.name === name.toLowerCase()).map((r) => ({ ...r }))
			);
		},
		create(_zone, record) {
			check();
			const r = { id: randomUUID(), proxied: false, ...record, name: inZone(record.name) };
			store.push(r);
			// (copies, as from a server: a record that was read does not change with the one there)
			return Promise.resolve({ ...r });
		},
		update(_zone, id, record) {
			check();
			const r = store.find((x) => x.id === id);
			if (!r) throw new DnsError('Record not found');
			Object.assign(r, record, { name: inZone(record.name) });
			return Promise.resolve({ ...r });
		},
		remove(_zone, id) {
			check();
			const i = store.findIndex((x) => x.id === id);
			if (i >= 0) store.splice(i, 1);
			return Promise.resolve();
		},
		purge(_zone, hosts) {
			check();
			purged.push(hosts.map(inZone));
			return Promise.resolve();
		}
	};
}
