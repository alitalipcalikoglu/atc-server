// The DNS records of the mail domains: read at the DNS provider of the panel (or from public DNS for a
// zone it does not have), held against what mail needs, and written there once the owner said so.
import { inMailTurn, mailHeld } from './turn.js';
import { createHash, createPublicKey } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { getDb, type Db } from '#lib/server/db/index.js';
import { mailDomain } from '#lib/server/db/schema.js';
import { currentProvider, zoneOf } from '#lib/server/dns/provider.js';
import { DnsError, type DnsProvider, type DnsRecord, type DnsZone } from '#lib/server/dns/types.js';
import { errText } from '#lib/server/platform/error-text.js';
import { errMessage } from '#lib/shared/error-message.js';
import { fake } from '#lib/server/fake.js';
import { log } from '#lib/server/log.js';
import { resolveRecords, type RecordType } from '#lib/server/platform/names.js';
import { serverAddresses } from '#lib/server/host/server-identity.js';
import { served } from '#lib/server/sites/names.js';
import { listSites, parseDomains } from '#lib/server/sites/site-rows.js';
import { applyCaddy, caddyLater } from '#lib/server/caddy/load.js';
import type { MailDnsChange, MailDnsRemoval, MailDnsView, MailRecordId } from '#lib/mail.js';
import * as m from '#lib/paraglide/messages.js';
import { mailDnsNames, planMailDns, plainTxt, type Change, type Judged } from './dns-plan.js';
import { planMailDnsRemoval } from './dns-removal.js';
import { madePolicy, notePolicy } from './dns-policy.js';
import { asWas, noteRemoval, undoRemoval } from './dns-undo.js';
import { getMail, listDomains, mailRows } from './store.js';
import { mtaStsId, mtaStsPolicy } from './web.js';

type Found = readonly DnsRecord[] | null;

/** The records of a name in public DNS; null when a question got no answer. */
async function publicRecords(name: string, types: readonly RecordType[]): Promise<Found> {
	if (fake()) return [];
	const found = await resolveRecords(name, types).catch(() => null);
	return found && found.map((r) => ({ id: '', name, proxied: false, ...r }));
}

const RECORD_TYPES: Record<MailRecordId, readonly RecordType[]> = {
	address: ['A', 'AAAA'],
	mx: ['MX'],
	spf: ['TXT'],
	dkim: ['TXT'],
	dmarc: ['TXT'],
	mtaStsHost: ['A', 'AAAA'],
	mtaSts: ['TXT'],
	tlsRpt: ['TXT'],
	autoconfig: ['A', 'AAAA']
};

type Source = { provider: DnsProvider; zones: DnsZone[] } | null;
/** `of`: the mail name and the key it was made for. */
type Plan = { judged: Judged[]; source: Source; error: string | null; of: string };
const madeFor = (domain: string, db: Db): string =>
	JSON.stringify([
		getMail(db)?.hostname,
		listDomains(db).find((d) => d.domain === domain)?.dkimKeyEnc
	]);

async function sourceNow(): Promise<{ source: Source; error: string | null }> {
	try {
		const provider = currentProvider();
		return { source: provider && { provider, zones: await provider.zones() }, error: null };
	} catch (err) {
		return { source: null, error: errText(err) };
	}
}

type Answers = { found: (name: string) => Found; error: string | null };
/** What the names of a domain say now: at the provider, or in public DNS for a zone it has not. */
async function askNames(domain: string, hostname: string, source: Source): Promise<Answers> {
	let error: string | null = null;
	const names = new Map<string, RecordType[]>();
	for (const [id, name] of Object.entries(mailDnsNames(domain, hostname)))
		names.set(name, [...(names.get(name) ?? []), ...RECORD_TYPES[id as MailRecordId]]);
	const found = new Map(
		await Promise.all(
			[...names].map(async ([name, types]): Promise<[string, Found]> => {
				const zone = source && zoneOf(name, source.zones);
				if (!zone) return [name, await publicRecords(name, types)];
				try {
					return [name, await source.provider.records(zone, name)];
				} catch (err) {
					error = errText(err);
					return [name, null];
				}
			})
		)
	);
	return { found: (name) => found.get(name) ?? null, error };
}
/** A server whose address nobody told: its records cannot be judged, the others can. */
const ownV4 = (): Promise<string | null> =>
	serverAddresses().then(
		(a) => a.v4,
		() => null
	);
const publicKeyOf = (key: string): string =>
	createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64');

async function planNow(domain: string, db: Db): Promise<Plan> {
	const key = (await mailRows(db)).domains.find((d) => d.domain === domain)?.dkimKey;
	const [s, of] = [getMail(db), madeFor(domain, db)];
	if (!s || !key) throw new DnsError(m.mail_error_domain_unknown());
	const [{ source, error: noSource }, v4] = await Promise.all([sourceNow(), ownV4()]);
	const { found, error } = await askNames(domain, s.hostname, source);
	const judged = planMailDns({
		domain,
		hostname: s.hostname,
		v4,
		dkimKey: publicKeyOf(key),
		mtaStsId: mtaStsId(mtaStsPolicy(s.hostname, s.cert)),
		found
	});
	return { judged, source, error: error ?? noSource, of };
}

const nameOf = (c: Change): string => (c.action === 'remove' ? c.from.name : c.record.name);
/** The changes in zones the provider has; the others are the owner's to make. */
const possible = ({ judged, source }: Plan): Change[] =>
	source
		? judged.flatMap((j) => j.changes).filter((c) => zoneOf(nameOf(c), source.zones) !== null)
		: [];
const textOf = (r: { type: string; content: string; priority?: number }): string =>
	r.type === 'TXT'
		? plainTxt(r.content)
		: r.priority === undefined
			? r.content
			: `${r.priority} ${r.content}`;
const changeView = (c: Change): MailDnsChange => ({
	action: c.action,
	type: c.action === 'remove' ? c.from.type : c.record.type,
	name: nameOf(c),
	from: c.action === 'create' ? null : textOf(c.from),
	to: c.action === 'remove' ? null : textOf(c.record)
});
const stampOf = (changes: Change[]): string =>
	createHash('sha256').update(JSON.stringify(changes)).digest('hex').slice(0, 32);

/** Caddy answers for the names of the domain that point here, and orders certificates for no other. */
async function learnWebNames(domain: string, { judged, of }: Plan, db: Db): Promise<void> {
	const row = listDomains(db).find((d) => d.domain === domain);
	// a restore put other records there since: the next look judges those
	if (!row || mailHeld() || of !== madeFor(domain, db)) return;
	const here = (id: string, now: boolean): boolean => {
		const state = judged.find((j) => j.view.id === id)?.view.state;
		return state === 'unknown' ? now : state === 'ok';
	};
	const next = {
		mtaSts: here('mtaStsHost', row.mtaSts),
		autoconfig: here('autoconfig', row.autoconfig)
	};
	if (next.mtaSts === row.mtaSts && next.autoconfig === row.autoconfig) return;
	db.update(mailDomain).set(next).where(eq(mailDomain.domain, domain)).run();
	// saved already, so the next look finds nothing new and would not tell Caddy again
	await applyCaddy(db).catch((err: unknown) => caddyLater(err, () => applyCaddy(db)));
}

export async function mailDns(domain: string, db: Db = getDb()): Promise<MailDnsView> {
	const plan = await planNow(domain, db);
	void learnWebNames(domain, plan, db).catch((err: unknown) =>
		log.warn({ err: errMessage(err) }, 'caddy not told of the names of a mail domain')
	);
	const changes = possible(plan);
	const open = plan.judged.flatMap((j) => j.changes);
	return {
		domain,
		records: plan.judged.map((j) => j.view),
		changes: changes.map(changeView),
		stamp: stampOf(changes),
		byHand: open.length - changes.length,
		error: plan.error
	};
}

/**
 * Makes the changes the owner saw; when the records moved on since, nothing is written. In one turn
 * from the plan to the last record: a restore or a removal of the domain in between left the records
 * of what was there before.
 */
export async function writeMailDns(
	domain: string,
	stamp: string,
	db: Db = getDb()
): Promise<{ written: number }> {
	const written = await inMailTurn(() => writeNow(domain, stamp, db));
	if (written === null) return { written: 0 };
	await planNow(domain, db)
		.then((plan) => learnWebNames(domain, plan, db))
		.catch((err: unknown) =>
			log.warn({ err: errMessage(err) }, 'caddy not told of the names of a mail domain')
		);
	return { written };
}

async function make(
	changes: Change[],
	{ provider, zones }: NonNullable<Source>,
	db: Db
): Promise<void> {
	for (const c of changes) await makeOne(c, provider, zoneOf(nameOf(c), zones)!, db);
}
/** Makes one change; answers with what takes it back. */
async function makeOne(
	c: Change,
	provider: DnsProvider,
	zone: DnsZone,
	db: Db
): Promise<() => Promise<unknown>> {
	if (c.action === 'create') {
		const made = await provider.create(zone, c.record);
		notePolicy(made, db);
		return () => provider.remove(zone, made.id);
	}
	if (c.action === 'update') {
		await provider.update(zone, c.id, c.record);
		return () => provider.update(zone, c.id, asWas(c.from));
	}
	await provider.remove(zone, c.id);
	return () => provider.create(zone, asWas(c.from));
}

/**
 * All of the changes or none. A provider that refused one half way left the domain between two
 * setups: the new MX beside the old SPF. What cannot be taken back is named in the error.
 */
async function makeAll(
	changes: Change[],
	{ provider, zones }: NonNullable<Source>,
	db: Db
): Promise<void> {
	const done: { c: Change; undo: () => Promise<unknown> }[] = [];
	try {
		for (const c of changes)
			done.push({ c, undo: await makeOne(c, provider, zoneOf(nameOf(c), zones)!, db) });
	} catch (e) {
		const stay: string[] = [];
		for (const { c, undo } of done.reverse())
			await undo().catch((err: unknown) => {
				log.warn({ name: nameOf(c), err: errMessage(err) }, 'a mail record was not taken back');
				const { type, name } = changeView(c);
				stay.push(`${type} ${name}`);
			});
		throw new DnsError(
			stay.length
				? m.mail_dns_half({ error: errText(e), records: stay.join(', ') })
				: m.mail_dns_undone({ error: errText(e) })
		);
	}
}

/**
 * Writes the number of the policy as it is now into the record the panel made for the last one.
 * `right`: it stands there already, or the owner publishes none. `later`: DNS did not answer.
 */
export const renewPolicyId = (
	domain: string,
	db: Db
): Promise<'right' | 'written' | 'byHand' | 'later'> =>
	inMailTurn(async () => {
		const { judged, source } = await planNow(domain, db);
		const policy = judged.find((j) => j.view.id === 'mtaSts');
		if (!policy || policy.view.state === 'unknown') return 'later';
		if (policy.view.state !== 'different') return 'right';
		if (!source || policy.changes.some((c) => zoneOf(nameOf(c), source.zones) === null))
			return 'byHand';
		await makeAll(policy.changes, source, db);
		return 'written';
	});

/** How many records were written; null without a provider. */
async function writeNow(domain: string, stamp: string, db: Db): Promise<number | null> {
	const plan = await planNow(domain, db);
	const changes = possible(plan);
	if (stampOf(changes) !== stamp) throw new DnsError(m.mail_dns_moved());
	if (!plan.source) return null;
	await makeAll(changes, plan.source, db);
	return changes.length;
}

type Removal = {
	changes: Change[];
	byHand: Change[];
	source: Source;
	error: string | null;
	/** The ids of what stands at the names now. */
	standing: Map<string, string[]>;
};
async function planRemoval(db: Db): Promise<Removal> {
	const s = getMail(db);
	if (!s) throw new DnsError(m.mail_error_none());
	const [{ source, error: noSource }, v4, { domains }] = await Promise.all([
		sourceNow(),
		ownV4(),
		mailRows(db)
	]);
	const taken = new Set([
		...listSites(db).flatMap(parseDomains),
		...served(db).flatMap((n) => (n.owner === 'panel' ? [n.domain] : []))
	]);
	let error = noSource;
	// the address of the mail server's name comes up for every domain
	const all = new Map<string, Change>();
	const standing: Removal['standing'] = new Map();
	const madeHere = madePolicy(db);
	for (const { domain, dkimKey } of domains) {
		const asked = await askNames(domain, s.hostname, source);
		error ??= asked.error;
		for (const c of planMailDnsRemoval({
			domain,
			hostname: s.hostname,
			v4,
			dkimKey: publicKeyOf(dkimKey),
			taken,
			madeHere,
			found: asked.found
		})) {
			all.set(JSON.stringify(c), c);
			standing.set(nameOf(c), (asked.found(nameOf(c)) ?? []).map((r) => r.id).slice(0, 100));
		}
	}
	const here = (c: Change) => source !== null && zoneOf(nameOf(c), source.zones) !== null;
	const list = [...all.values()];
	return {
		changes: list.filter(here),
		byHand: list.filter((c) => !here(c)),
		source,
		error,
		standing
	};
}

/** The records that go with the mail server, for the owner to see first. */
export async function mailDnsRemoval(db: Db = getDb()): Promise<MailDnsRemoval> {
	const { changes, byHand, error } = await planRemoval(db);
	return {
		changes: changes.map(changeView),
		byHand: byHand.map(changeView),
		stamp: stampOf(changes),
		error
	};
}

/**
 * Removes the records the owner saw; when they moved on since, none is touched, and when the provider
 * refuses one the others come back. Called by the removal of the mail server, which holds it for
 * itself and says when that is over (`forgetRemoval`, or `undoRemoval` when it did not work).
 */
export async function removeMailDns(
	stamp: string,
	db: Db = getDb(),
	emit: (line: string) => void = () => undefined
): Promise<MailDnsChange[]> {
	const { changes, source, error, standing } = await planRemoval(db);
	if (error !== null) throw new DnsError(error);
	if (stampOf(changes) !== stamp) throw new DnsError(m.mail_dns_moved());
	if (!source || !changes.length) return [];
	noteRemoval(
		changes.flatMap((c) =>
			c.action === 'create' ? [] : [{ ...c, beside: standing.get(nameOf(c)) ?? [] }]
		),
		db
	);
	try {
		await make(changes, source, db);
	} catch (e) {
		await undoRemoval(db, emit).catch(() => undefined);
		throw e;
	}
	return changes.map(changeView);
}
