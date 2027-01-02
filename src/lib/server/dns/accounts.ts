// The accounts at DNS providers (Settings › DNS): several, of one provider or of different ones. To
// the rest of the panel they are one provider: a zone is worked with through the account it is in.
import { asc, eq } from 'drizzle-orm';
import { DNS_NAMES, type DnsKind } from '#lib/dns-providers.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { getDb, type Db, type DbOrTx } from '#lib/server/db/index.js';
import { dnsAccount } from '#lib/server/db/schema.js';
import { freeSlug, slugify } from '#lib/server/platform/slug.js';
import * as m from '#lib/paraglide/messages.js';
import { providerFor, usableZones } from './provider.js';
import { DnsError, type DnsAccountView, type DnsProvider, type DnsZone } from './types.js';

type Row = typeof dnsAccount.$inferSelect;
export const MAX_DNS_ACCOUNTS = 20;

/** In the order they were added: of two accounts with one zone the first has the word. */
const rows = (db: DbOrTx): Row[] =>
	db.select().from(dnsAccount).orderBy(asc(dnsAccount.createdAt), asc(dnsAccount.id)).all();
const zonesIn = (r: Row): string[] => JSON.parse(r.zones) as string[];

export function dnsAccounts(db: DbOrTx = getDb()): DnsAccountView[] {
	const seen = new Set<string>();
	return rows(db).map((r) => {
		const zones = zonesIn(r);
		const elsewhere = zones.filter((z) => seen.has(z));
		for (const z of zones) seen.add(z);
		const { id, name, kind, checkedAt } = r;
		return { id, name, kind, zones, elsewhere, checkedAt };
	});
}
export const dnsConnected = (db: DbOrTx = getDb()): boolean => rows(db).length > 0;
/** The zones of every account, as they were at the last check. */
export const dnsZoneNames = (db: DbOrTx = getDb()): string[] => [
	...new Set(rows(db).flatMap(zonesIn))
];
/** Whether one of the accounts keeps copies of pages it can be told to clear. */
export const dnsKeepsCopies = (db: DbOrTx = getDb()): boolean =>
	rows(db).some((r) => r.kind === 'cloudflare');

type Account = { row: Row; provider: DnsProvider };

/**
 * Every account as one provider, or null when there is none. An account that does not answer stands
 * for the zones it had: work on those fails with its own words, and the others go on. Told as a zone
 * nobody manages, a name of it would have looked like one to be opened by hand.
 */
export function currentProvider(db: Db = getDb()): DnsProvider | null {
	const accounts: Account[] = rows(db).map((row) => ({
		row,
		provider: providerFor(row.kind, decryptSecret(row.tokenEnc))
	}));
	if (!accounts.length) return null;
	/** Why an account listed nothing in the last look. */
	const silent = new Map<string, unknown>();
	// a zone kept from a panel with one account has no account in it: known by its name then
	const of = (zone: DnsZone): Account => {
		const a = zone.account
			? accounts.find((x) => x.row.id === zone.account)
			: (accounts.find((x) => zonesIn(x.row).includes(zone.name)) ?? accounts[0]);
		if (!a) throw new DnsError(m.dns_error_no_zone({ domain: zone.name }));
		if (silent.has(a.row.id)) throw silent.get(a.row.id);
		return a;
	};
	const withIt = async <T>(zone: DnsZone, work: (p: DnsProvider) => Promise<T>): Promise<T> =>
		work(of(zone).provider);
	return {
		async zones() {
			const answers = await Promise.allSettled(accounts.map((a) => a.provider.zones()));
			silent.clear();
			const found = accounts.flatMap(({ row }, i): (DnsZone & { usable: boolean })[] => {
				const got = answers[i];
				const known = new Set(zonesIn(row));
				if (got.status === 'rejected') silent.set(row.id, got.reason);
				const listed =
					got.status === 'fulfilled' ? got.value : [...known].map((name) => ({ id: '', name }));
				return listed.map((z) => ({ ...z, account: row.id, usable: known.has(z.name) }));
			});
			if (silent.size === accounts.length) throw silent.get(accounts[0].row.id);
			// one account per zone: the first whose token was seen reading its records
			const first = new Map<string, DnsZone & { usable: boolean }>();
			for (const z of found) {
				const has = first.get(z.name);
				if (!has || (!has.usable && z.usable)) first.set(z.name, z);
			}
			return [...first.values()].map(({ id, name, account }) => ({ id, name, account }));
		},
		records: (zone, name) => withIt(zone, (p) => p.records(zone, name)),
		create: (zone, record) => withIt(zone, (p) => p.create(zone, record)),
		update: (zone, id, record) => withIt(zone, (p) => p.update(zone, id, record)),
		remove: (zone, id) => withIt(zone, (p) => p.remove(zone, id)),
		...(accounts.some((a) => 'purge' in a.provider)
			? {
					purge: (zone: DnsZone, hosts: readonly string[]) =>
						withIt(zone, async (p) => p.purge?.(zone, hosts)),
					keepsCopies: (zone: DnsZone) =>
						'purge' in (accounts.find((a) => a.row.id === zone.account)?.provider ?? {})
				}
			: {})
	};
}

const namesOf = (zones: readonly DnsZone[]): string =>
	JSON.stringify([...new Set(zones.map((z) => z.name))].sort());

/** A name no other account has: the one given, or the provider's with a number behind it. */
function freeName(given: string, kind: DnsKind, others: readonly Row[]): string {
	const taken = new Set(others.map((r) => r.name.toLowerCase()));
	if (given) {
		if (taken.has(given.toLowerCase())) throw new DnsNameTaken(m.dns_error_name_taken());
		return given;
	}
	for (let n = 1; ; n++) {
		const name = n === 1 ? DNS_NAMES[kind] : `${DNS_NAMES[kind]} ${n}`;
		if (!taken.has(name.toLowerCase())) return name;
	}
}
export class DnsNameTaken extends Error {}

/** Checks a token by working with its zones and stores it; throws DnsError when it is no use. */
export async function addDnsAccount(
	input: { name?: string; kind: DnsKind; token: string },
	db: Db = getDb()
): Promise<DnsAccountView> {
	const { kind, token } = input;
	const given = input.name?.trim() ?? '';
	freeName(given, kind, rows(db));
	const zones = await usableZones(kind, providerFor(kind, token));
	const id = db.transaction((tx) => {
		const now = rows(tx);
		if (now.length >= MAX_DNS_ACCOUNTS)
			throw new DnsError(m.dns_error_too_many({ max: MAX_DNS_ACCOUNTS }));
		// looked at again: the zones took a while to ask for
		const name = freeName(given, kind, now);
		const id = freeSlug(slugify(name) || kind, (x) => now.some((r) => r.id === x));
		const at = new Date().toISOString();
		const made = { id, name, kind, tokenEnc: encryptSecret(token), zones: namesOf(zones) };
		tx.insert(dnsAccount)
			.values({ ...made, checkedAt: at, createdAt: at })
			.run();
		return id;
	});
	return dnsAccounts(db).find((a) => a.id === id)!;
}

/**
 * Another name, and a new token when one is given (checked like the first). Null when the account
 * went in the meantime.
 */
export async function changeDnsAccount(
	input: { id: string; name: string; token?: string },
	db: Db = getDb()
): Promise<DnsAccountView | null> {
	const one = () => rows(db).find((r) => r.id === input.id);
	const before = one();
	if (!before) return null;
	const others = () => rows(db).filter((r) => r.id !== input.id);
	const given = input.name.trim();
	freeName(given, before.kind, others());
	const zones = input.token
		? await usableZones(before.kind, providerFor(before.kind, input.token))
		: null;
	if (!one()) return null;
	db.update(dnsAccount)
		.set({
			name: freeName(given, before.kind, others()),
			...(zones && {
				tokenEnc: encryptSecret(input.token!),
				zones: namesOf(zones),
				checkedAt: new Date().toISOString()
			})
		})
		.where(eq(dnsAccount.id, input.id))
		.run();
	return dnsAccounts(db).find((a) => a.id === input.id) ?? null;
}

/** Lists the zones of an account again with its token and remembers them. */
export async function recheckDnsAccount(
	id: string,
	db: Db = getDb()
): Promise<DnsAccountView | null> {
	const one = () => rows(db).find((r) => r.id === id);
	const before = one();
	if (!before) return null;
	const zones = await usableZones(
		before.kind,
		providerFor(before.kind, decryptSecret(before.tokenEnc))
	);
	// read again: a token removed or replaced while the zones were asked for is not brought back
	if (one()?.tokenEnc !== before.tokenEnc) return null;
	db.update(dnsAccount)
		.set({ zones: namesOf(zones), checkedAt: new Date().toISOString() })
		.where(eq(dnsAccount.id, id))
		.run();
	return dnsAccounts(db).find((a) => a.id === id) ?? null;
}

export const removeDnsAccount = (id: string, db: Db = getDb()): void => {
	db.delete(dnsAccount).where(eq(dnsAccount.id, id)).run();
};
