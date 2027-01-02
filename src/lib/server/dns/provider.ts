// The DNS providers the panel can work with: one interface for listing zones and opening, changing
// and removing records (the connected accounts are in accounts.ts). Under ATC_E2E_FAKE_STATS=1 an in-memory provider with the zone `example.test`
// stands in for all of them.
import { fake } from '#lib/server/fake.js';
import { DNS_NAMES, type DnsKind } from '#lib/dns-providers.js';
import * as m from '#lib/paraglide/messages.js';
import { cloudflare } from './cloudflare.js';
import { digitalocean } from './digitalocean.js';
import { hetzner } from './hetzner.js';

export * from './types.js';
import type { DnsProvider, DnsZone } from './types.js';
import { DnsError } from './types.js';

/** The provider of the browser tests; its module is read only there. */
function standIn(kind: DnsKind, token: string): DnsProvider {
	const loaded = import('./fake.js').then((f) => f.fakeDns(token));
	return {
		zones: async () => (await loaded).zones(),
		records: async (...a) => (await loaded).records(...a),
		create: async (...a) => (await loaded).create(...a),
		update: async (...a) => (await loaded).update(...a),
		remove: async (...a) => (await loaded).remove(...a),
		...(kind === 'cloudflare'
			? { purge: async (zone, hosts) => (await loaded).purge!(zone, hosts) }
			: {})
	};
}

const REAL: Record<DnsKind, (token: string) => DnsProvider> = { cloudflare, digitalocean, hetzner };
export const providerFor = (kind: DnsKind, token: string): DnsProvider =>
	fake() ? standIn(kind, token) : REAL[kind](token);

/**
 * The zones whose DNS records the token can work with. Listing zones needs only Zone › Read, and
 * the zone list shows the account's permissions, not the token's: reading the records of each
 * zone is the real test. Throws DnsError when no zone is usable.
 */
export async function usableZones(kind: DnsKind, provider: DnsProvider): Promise<DnsZone[]> {
	const zones = await provider.zones().catch((e: unknown) => {
		// the provider's own words are short and in English: its name goes with them
		throw e instanceof DnsError
			? new DnsError(m.dns_said_no({ provider: DNS_NAMES[kind], said: e.message }))
			: e;
	});
	if (!zones.length) throw new DnsError(m.dns_sees_no_zone() + needs('Zone › Zone › Read', kind));
	const ok: DnsZone[] = [];
	let refused = '';
	for (let i = 0; i < zones.length; i += ZONE_CHECKS) {
		const batch = zones.slice(i, i + ZONE_CHECKS);
		const results = await Promise.allSettled(batch.map((z) => provider.records(z, z.name)));
		results.forEach((r, j) => {
			if (r.status === 'fulfilled') ok.push(batch[j]);
			else if (r.reason instanceof DnsError) refused = r.reason.message;
			else throw r.reason;
		});
	}
	if (!ok.length)
		throw new DnsError(
			m.dns_reads_no_records({ said: refused }) + needs('Zone › DNS › Edit', kind)
		);
	return ok;
}
/** Which permission of Cloudflare's is missing; the others have none of their own for this. */
const needs = (permission: string, kind: DnsKind): string =>
	kind === 'cloudflare' ? ` ${m.dns_needs_permission({ permission })}` : '';
/** Zones checked at once. */
const ZONE_CHECKS = 4;

/** The zone a name belongs to: the longest zone name it ends with. */
export function zoneOf<Z extends { name: string }>(name: string, zones: readonly Z[]): Z | null {
	const host = name.toLowerCase().replace(/^\*\./, '');
	let best: Z | null = null;
	for (const z of zones)
		if (
			(host === z.name || host.endsWith(`.${z.name}`)) &&
			(!best || z.name.length > best.name.length)
		)
			best = z;
	return best;
}
