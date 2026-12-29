// The DNS provider behind the panel: one interface for listing zones and opening, changing and
// removing records. Under ATC_E2E_FAKE_STATS=1 an in-memory provider with the zone `example.test`
// stands in for all of them.
import { fake } from '#lib/server/fake.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { getDb, type Db, type DbOrTx } from '#lib/server/db/index.js';
import { deleteSetting, getSetting, setSetting } from '#lib/server/settings.js';
import type { DnsKind } from '#lib/dns-providers.js';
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

import type { DnsSettings } from './types.js';

/** What the UI may know: never the token. */
export function dnsSettings(db: DbOrTx = getDb()): DnsSettings | null {
	const s = getSetting('dns_provider', db);
	return s ? { kind: s.kind, zones: s.zones, checkedAt: s.checkedAt } : null;
}

/** The configured provider, or null when there is none. */
export function currentProvider(db: Db = getDb()): DnsProvider | null {
	const s = getSetting('dns_provider', db);
	return s ? providerFor(s.kind, decryptSecret(s.tokenEnc)) : null;
}

/**
 * The zones whose DNS records the token can work with. Listing zones needs only Zone › Read, and
 * the zone list shows the account's permissions, not the token's: reading the records of each
 * zone is the real test. Throws DnsError when no zone is usable.
 */
async function usableZones(kind: DnsKind, provider: DnsProvider): Promise<DnsZone[]> {
	const zones = await provider.zones();
	if (!zones.length)
		throw new DnsError(`The token sees no zone${needs('Zone › Zone › Read', kind)}`);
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
			`The token lists the zones but cannot read their DNS records${refused ? ` (${refused})` : ''}${needs('Zone › DNS › Edit', kind)}`
		);
	return ok;
}
/** Which permission of Cloudflare's is missing; the others have none of their own for this. */
const needs = (permission: string, kind: DnsKind): string =>
	kind === 'cloudflare' ? `: give it ${permission} on the zones.` : '.';
/** Zones checked at once. */
const ZONE_CHECKS = 4;

/** Checks a token by working with its zones and stores it; throws DnsError when it cannot be used. */
export async function saveToken(
	kind: DnsKind,
	token: string,
	db: Db = getDb()
): Promise<DnsSettings> {
	const zones = await usableZones(kind, providerFor(kind, token));
	const value = {
		kind,
		tokenEnc: encryptSecret(token),
		zones: zones.map((z) => z.name).sort(),
		checkedAt: new Date().toISOString()
	};
	setSetting('dns_provider', value, db);
	return { kind: value.kind, zones: value.zones, checkedAt: value.checkedAt };
}

/** Lists the zones again with the stored token and remembers them. */
export async function recheck(db: Db = getDb()): Promise<DnsSettings | null> {
	const s = getSetting('dns_provider', db);
	if (!s) return null;
	const zones = await usableZones(s.kind, providerFor(s.kind, decryptSecret(s.tokenEnc)));
	// read again: a token removed or replaced while the zones were asked for is not brought back
	const now = getSetting('dns_provider', db);
	if (!now || now.tokenEnc !== s.tokenEnc) return null;
	const next = {
		...now,
		zones: zones.map((z) => z.name).sort(),
		checkedAt: new Date().toISOString()
	};
	setSetting('dns_provider', next, db);
	return { kind: next.kind, zones: next.zones, checkedAt: next.checkedAt };
}

export const removeToken = (db: Db = getDb()): void => deleteSetting('dns_provider', db);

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
