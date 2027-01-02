// The address records of a site's domains at the DNS provider: what each name points at compared
// with this server's public address, and pointing a name at this server (A for IPv4, AAAA for IPv6,
// never through Cloudflare's proxy).
import { errText } from '#lib/server/platform/error-text.js';
import { isIP } from 'node:net';
import { serverAddresses, type ServerAddresses } from '#lib/server/host/server-identity.js';
import { currentProvider } from './accounts.js';
import { zoneOf } from './provider.js';
import * as m from '#lib/paraglide/messages.js';
import { DnsError, type DnsProvider, type DnsRecord, type DnsZone } from './types.js';

export type DomainDnsState =
	/** Points at this server. */
	| 'ok'
	/** Answers through Cloudflare's proxy: visitors reach Cloudflare, which forwards here. */
	| 'proxied'
	/** Points at another address. */
	| 'other'
	/** An alias (CNAME) to another name. */
	| 'alias'
	/** No address record. */
	| 'missing'
	/** The provider does not manage the name's zone. */
	| 'unmanaged';

export type DomainDns = {
	domain: string;
	zone: string | null;
	state: DomainDnsState;
	/** What the name points at now (addresses or the alias target). */
	values: string[];
};
export type SiteDns =
	| { kind: 'none' }
	| { kind: 'error'; error: string }
	| { kind: 'ok'; address: string; domains: DomainDns[] };

const ADDRESS = new Set(['A', 'AAAA']);

/** One spelling per address: IPv6 can be written in several ways. */
const same = (ip: string): string =>
	isIP(ip) === 6 ? new URL(`http://[${ip}]`).hostname.slice(1, -1) : ip;

export function judgeRecords(
	records: readonly DnsRecord[],
	own: ServerAddresses
): Omit<DomainDns, 'domain' | 'zone'> {
	const alias = records.find((r) => r.type === 'CNAME');
	if (alias) return { state: 'alias', values: [alias.content] };
	const addr = records.filter((r) => ADDRESS.has(r.type));
	if (!addr.length) return { state: 'missing', values: [] };
	const values = addr.map((r) => r.content);
	if (addr.some((r) => r.proxied)) return { state: 'proxied', values };
	const here = new Set([own.v4, own.v6].filter((x) => x !== null).map(same));
	return { state: addr.every((r) => here.has(same(r.content))) ? 'ok' : 'other', values };
}

async function zonesOf(provider: DnsProvider): Promise<DnsZone[]> {
	return provider.zones();
}

/** The records of every domain; never throws (an unreachable provider is a state of its own). */
export async function siteDns(domains: readonly string[]): Promise<SiteDns> {
	const provider = currentProvider();
	if (!provider) return { kind: 'none' };
	try {
		const [zones, own] = await Promise.all([zonesOf(provider), serverAddresses()]);
		const out = await Promise.all(
			domains.map(async (domain): Promise<DomainDns> => {
				const zone = zoneOf(domain, zones);
				if (!zone) return { domain, zone: null, state: 'unmanaged', values: [] };
				return {
					domain,
					zone: zone.name,
					...judgeRecords(await provider.records(zone, domain), own)
				};
			})
		);
		return { kind: 'ok', address: own.v4 ?? own.v6 ?? '', domains: out };
	} catch (err) {
		return { kind: 'error', error: errText(err) };
	}
}

/** Where the records of a name are kept, and the addresses of this server, asked now. */
async function placeOf(domain: string) {
	const provider = currentProvider();
	if (!provider) throw new DnsError(m.dns_error_no_provider());
	const [zones, own] = await Promise.all([zonesOf(provider), serverAddresses(true)]);
	const zone = zoneOf(domain, zones);
	if (!zone) throw new DnsError(m.dns_error_no_zone({ domain }));
	return { provider, zone, own };
}

/**
 * Points a name at this server, with the address asked now. One record per family is kept: IPv4 is
 * opened when missing; IPv6 is corrected when the server has such an address and stays as it is when
 * it already is ours. Every other address record of the name is removed. An alias is left alone (the
 * user removes it at the provider): replacing it silently could break whatever it pointed at.
 */
export async function pointAtServer(
	domain: string
): Promise<{ address: string; record: DnsRecord }> {
	const { provider, zone, own } = await placeOf(domain);
	const records = await provider.records(zone, domain);
	if (records.some((r) => r.type === 'CNAME')) throw new DnsError(m.dns_error_cname({ domain }));
	const addr = records.filter((r) => ADDRESS.has(r.type));
	const set = async (type: 'A' | 'AAAA', address: string): Promise<DnsRecord> => {
		const all = addr.filter((r) => r.type === type);
		const keep = all.find((r) => same(r.content) === same(address)) ?? all[0];
		const want = { type, name: domain, content: address } as const;
		const right = keep && same(keep.content) === same(address) && !keep.proxied;
		const record = !keep
			? await provider.create(zone, want)
			: right
				? keep
				: await provider.update(zone, keep.id, want);
		for (const r of all) if (r !== keep) await provider.remove(zone, r.id);
		return record;
	};
	const main = own.v4
		? { address: own.v4, record: await set('A', own.v4) }
		: { address: own.v6!, record: await set('AAAA', own.v6!) };
	// the other family: corrected when it is there and this server has one, removed when it has none
	const rest = addr.filter((r) => r.type !== main.record.type);
	if (own.v4 && own.v6 && rest.length) await set('AAAA', own.v6);
	else for (const r of rest) await provider.remove(zone, r.id);
	return main;
}

/**
 * Removes the address records of a domain that point at this server (a deleted site's names); a
 * record pointing anywhere else, an alias and every other type stay. Returns how many went.
 */
export async function removeServerRecords(domain: string): Promise<number> {
	const { provider, zone, own } = await placeOf(domain);
	const here = new Set([own.v4, own.v6].filter((x) => x !== null).map(same));
	const mine = (await provider.records(zone, domain)).filter(
		(r) => ADDRESS.has(r.type) && here.has(same(r.content))
	);
	for (const r of mine) await provider.remove(zone, r.id);
	return mine.length;
}
