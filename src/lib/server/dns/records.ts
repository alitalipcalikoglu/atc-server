// The address records of a site's domains at the DNS provider: what each name points at compared
// with this server's public address, and pointing a name at this server (A for IPv4, AAAA for IPv6,
// never through Cloudflare's proxy).
import { isIP } from 'node:net';
import { getSetting } from '#lib/server/settings.js';
import { lookupPublicIp } from '#lib/server/server-identity.js';
import { currentProvider, zoneOf } from './provider.js';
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

/** This server's public address: the one found last, or asked now. */
export async function serverAddress(): Promise<string> {
	return getSetting('public_ip')?.ip ?? (await lookupPublicIp());
}

export function judgeRecords(
	records: readonly DnsRecord[],
	address: string
): Omit<DomainDns, 'domain' | 'zone'> {
	const alias = records.find((r) => r.type === 'CNAME');
	if (alias) return { state: 'alias', values: [alias.content] };
	const addr = records.filter((r) => ADDRESS.has(r.type));
	if (!addr.length) return { state: 'missing', values: [] };
	const values = addr.map((r) => r.content);
	if (addr.some((r) => r.proxied)) return { state: 'proxied', values };
	return { state: addr.every((r) => r.content === address) ? 'ok' : 'other', values };
}

async function zonesOf(provider: DnsProvider): Promise<DnsZone[]> {
	return provider.zones();
}

/** The records of every domain; never throws (an unreachable provider is a state of its own). */
export async function siteDns(domains: readonly string[]): Promise<SiteDns> {
	const provider = currentProvider();
	if (!provider) return { kind: 'none' };
	try {
		const [zones, address] = await Promise.all([zonesOf(provider), serverAddress()]);
		const out = await Promise.all(
			domains.map(async (domain): Promise<DomainDns> => {
				const zone = zoneOf(domain, zones);
				if (!zone) return { domain, zone: null, state: 'unmanaged', values: [] };
				return {
					domain,
					zone: zone.name,
					...judgeRecords(await provider.records(zone, domain), address)
				};
			})
		);
		return { kind: 'ok', address, domains: out };
	} catch (err) {
		return { kind: 'error', error: err instanceof Error ? err.message : String(err) };
	}
}

/**
 * Points a name at this server: the first address record of the right type is changed, other
 * address records of the name are removed, a missing one is opened. An alias is left alone (the
 * user removes it at the provider): replacing it silently could break whatever it pointed at.
 */
export async function pointAtServer(
	domain: string
): Promise<{ address: string; record: DnsRecord }> {
	const provider = currentProvider();
	if (!provider) throw new DnsError('No DNS provider is set up.');
	const [zones, address] = await Promise.all([zonesOf(provider), serverAddress()]);
	const zone = zoneOf(domain, zones);
	if (!zone) throw new DnsError(`The provider does not manage the zone of ${domain}.`);
	const type = isIP(address) === 6 ? 'AAAA' : 'A';
	const records = await provider.records(zone, domain);
	if (records.some((r) => r.type === 'CNAME'))
		throw new DnsError(`${domain} is an alias (CNAME); remove it at the provider first.`);
	const addr = records.filter((r) => ADDRESS.has(r.type));
	const keep = addr.find((r) => r.type === type);
	for (const r of addr) if (r !== keep) await provider.remove(zone, r.id);
	const want = { type, name: domain, content: address } as const;
	const record = keep
		? await provider.update(zone, keep.id, want)
		: await provider.create(zone, want);
	return { address, record };
}
