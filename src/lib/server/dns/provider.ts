// The DNS provider behind the panel: one interface for listing zones and opening, changing and
// removing records. Cloudflare is the real one; under ATC_E2E_FAKE_STATS=1 an in-memory provider
// with the zone `example.test` stands in for it.
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { deleteSetting, getSetting, setSetting } from '#lib/server/settings.js';
import { cloudflare } from './cloudflare.js';
import { fakeDns } from './fake.js';

export * from './types.js';
import type { DnsProvider } from './types.js';
import { DnsError } from './types.js';

const fake = () => process.env.ATC_E2E_FAKE_STATS === '1';

export const providerFor = (token: string): DnsProvider =>
	fake() ? fakeDns(token) : cloudflare(token);

import type { DnsSettings } from './types.js';

/** What the UI may know: never the token. */
export function dnsSettings(db: Db = getDb()): DnsSettings | null {
	const s = getSetting('dns_provider', db);
	return s ? { kind: s.kind, zones: s.zones, checkedAt: s.checkedAt } : null;
}

/** The configured provider, or null when there is none. */
export function currentProvider(db: Db = getDb()): DnsProvider | null {
	const s = getSetting('dns_provider', db);
	return s ? providerFor(decryptSecret(s.tokenEnc)) : null;
}

/** Checks a token by listing its zones and stores it; throws DnsError when it cannot be used. */
export async function saveToken(token: string, db: Db = getDb()): Promise<DnsSettings> {
	const zones = await providerFor(token).zones();
	if (!zones.length)
		throw new DnsError('The token sees no zone: give it Zone › Zone › Read on the zone.');
	const value = {
		kind: 'cloudflare' as const,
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
	const zones = await providerFor(decryptSecret(s.tokenEnc)).zones();
	const next = {
		...s,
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
