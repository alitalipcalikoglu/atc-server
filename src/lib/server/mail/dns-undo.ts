// The way back of a change to the mail server's DNS records: a removal of them all, or a write of those
// of a domain. What is about to change is written down first; while the mail server is still there, the
// records are put back as they were: after a provider that refused half way, after a container that
// could not be removed, and after a panel that stopped in between (the hourly look finds the note). What somebody else changed since is never written over.
import { plainTxt } from '#lib/server/dns/txt.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { currentProvider } from '#lib/server/dns/accounts.js';
import { zoneOf } from '#lib/server/dns/provider.js';
import type { DnsProvider, DnsRecord, DnsZone, NewRecord } from '#lib/server/dns/types.js';
import { log } from '#lib/server/log.js';
import { runningJob } from '#lib/server/platform/jobs.js';
import { deleteSetting, getSetting, setSetting } from '#lib/server/settings.js';
import { errMessage } from '#lib/shared/error-message.js';
import { fire, notify, resolve } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import { hostOf, type Change } from './dns-plan.js';
import { movePolicy } from './dns-policy.js';
import { getMail } from './store.js';
import { inMailTurnOrNot, MAIL_JOB } from './turn.js';

type Removed = Exclude<Change, { action: 'create' }>;
type Made = Extract<Change, { action: 'create' }>;
/**
 * A change of a removal or of a write (`write`: the domain): what it took (`from`) and what it wrote
 * in its place (`record`). `beside`: the ids of what stood at the name then; another record there is
 * somebody else's.
 */
export type Undoable =
	| {
			action: Removed['action'];
			id: string;
			from: DnsRecord;
			record?: NewRecord;
			beside?: string[];
			write?: string;
	  }
	| {
			action: Made['action'];
			id: string | null;
			record: NewRecord;
			beside: string[];
			write: string;
	  };

/** The record a change is about, as it is named to the owner. */
const about = (c: Undoable): NewRecord | DnsRecord => (c.action === 'create' ? c.record : c.from);
/** What tells a change from the others; a record that is not there yet has no id. */
const keyOf = (c: Undoable): string =>
	c.action === 'create' ? `+${c.record.type} ${c.record.name} ${c.record.content}` : c.id;

/** One that is still to be put back from before stays: with what the record was at first. */
export function noteChanges(changes: Undoable[], db: Db): void {
	const open = new Map((getSetting('mail_dns_undo', db) ?? []).map((c) => [keyOf(c), c]));
	const all = changes.map((c) => {
		const before = open.get(keyOf(c));
		return c.action === 'create' || !before || before.action === 'create'
			? c
			: { ...c, from: before.from };
	});
	const now = new Set(changes.map(keyOf));
	setSetting(
		'mail_dns_undo',
		[...[...open.values()].filter((c) => !now.has(keyOf(c))), ...all],
		db
	);
}
/** The provider said which record it made: one that somebody edits later is known by it. */
export function noteMade(record: NewRecord, id: string, db: Db): void {
	const open = getSetting('mail_dns_undo', db) ?? [];
	const key = keyOf({ action: 'create', id, record, beside: [], write: '' });
	setSetting(
		'mail_dns_undo',
		open.map((c) => (c.action === 'create' && keyOf(c) === key ? { ...c, id } : c)),
		db
	);
}
/** The records of a domain were written to the last one: nothing of it is to be put back. */
export function forgetWrite(domain: string, db: Db): void {
	const left = (getSetting('mail_dns_undo', db) ?? []).filter((c) => c.write !== domain);
	if (left.length) setSetting('mail_dns_undo', left, db);
	else forgetRemoval(db);
}
/** The mail server is gone, or its records are back. */
export function forgetRemoval(db: Db): void {
	deleteSetting('mail_dns_undo', db);
	resolve('mail.dns', 'undo', { title: say('mail_dns_undo_ok') }, { db });
}

/** A record as something to write again. */
export const asWas = (r: DnsRecord): NewRecord => ({
	type: r.type as NewRecord['type'],
	name: r.name,
	content: r.content,
	proxied: r.proxied,
	...(r.priority === undefined ? {} : { priority: r.priority })
});
type Said = Pick<DnsRecord, 'type' | 'content' | 'priority'>;
const textOf = (r: Said): string => (r.type === 'TXT' ? plainTxt(r.content) : hostOf(r.content));
const same = (a: Said, b: Said): boolean =>
	a.type === b.type && textOf(a) === textOf(b) && a.priority === b.priority;
/** Records of one kind stand for each other: a second one beside the first is another setup. */
function kindOf(r: Said): string {
	if (['A', 'AAAA', 'CNAME'].includes(r.type)) return 'address';
	return r.type === 'TXT' ? `TXT ${textOf(r).split(/[;\s]/, 1)[0].toLowerCase()}` : r.type;
}

/** Some records are not as they were yet (`records`); they stay noted. */
export class RecordsLeft extends Error {
	constructor(
		readonly records: string,
		why: string
	) {
		super(why);
	}
}
type Outcome = 'there' | 'back' | 'theirs';
/**
 * One record as it was; asked for first, so that doing it twice does no harm. 'theirs': somebody
 * changed the record or put another in its place since, and that stays.
 */
async function back(
	c: Extract<Undoable, { from: DnsRecord }>,
	all: readonly Undoable[],
	{ provider, zones, db }: { provider: DnsProvider; zones: DnsZone[]; db: Db }
): Promise<Outcome> {
	const zone = zoneOf(c.from.name, zones);
	// taken out of the account, or a token that no longer sees it: it may come back
	if (!zone) throw new Error(`the DNS provider does not list the zone of ${c.from.name}`);
	const there = await provider.records(zone, c.from.name);
	if (there.some((r) => same(r, c.from))) return 'there';
	// (where records have no number of their own, a changed one is known by what it says now)
	const { record } = c;
	const now = there.find((r) => r.id === c.id) ?? there.find((r) => record && same(r, record));
	if (c.action === 'update' || now) {
		if (!now || !c.record || !same(now, c.record)) return 'theirs';
		await provider.update(zone, now.id, asWas(c.from));
		return 'back';
	}
	const ours = (r: DnsRecord) =>
		c.beside?.includes(r.id) ||
		all.some(
			(o) => about(o).name === r.name && (same(r, about(o)) || (o.record && same(r, o.record)))
		);
	if (there.some((r) => kindOf(r) === kindOf(c.from) && !ours(r))) return 'theirs';
	const made = await provider.create(zone, asWas(c.from));
	movePolicy(c.id, made.id, db);
	return 'back';
}

/** A record the panel made goes again, unless somebody made it another one since. */
async function takeOut(
	c: Extract<Undoable, { action: 'create' }>,
	{ provider, zones }: { provider: DnsProvider; zones: DnsZone[] }
): Promise<Outcome> {
	const zone = zoneOf(c.record.name, zones);
	if (!zone) throw new Error(`the DNS provider does not list the zone of ${c.record.name}`);
	const there = await provider.records(zone, c.record.name);
	const now = there.find((r) => r.id === c.id);
	if (now && !same(now, c.record)) return 'theirs';
	// the panel stopped before it was told the id: the one that reads so and was not there before
	const made =
		now ?? (c.id ? null : there.find((r) => same(r, c.record) && !c.beside.includes(r.id)));
	if (!made) return 'there';
	await provider.remove(zone, made.id);
	return 'back';
}

/**
 * Puts back what the noted changes took (`only`: those of one write) and takes out what they made;
 * what is not as it was yet stays noted. The owner is told when that is so, and of each record that
 * was left as somebody else made it. Throws `RecordsLeft` while something is left.
 */
export async function undoRemoval(
	db: Db,
	emit: (line: string) => void,
	only: (c: Undoable) => boolean = () => true
): Promise<void> {
	const noted = getSetting<'mail_dns_undo'>('mail_dns_undo', db) ?? [];
	// the last one first: a name that was given to another kind of record is free again by then
	const changes = noted.filter(only).reverse();
	if (!changes.length) return;
	const left: Undoable[] = [];
	const theirs: string[] = [];
	let missing: string | null = null;
	const failed = (c: Undoable, e: unknown) => {
		missing = errMessage(e);
		left.push(c);
		emit(`!! ${nameOf(c)}: ${missing}`);
	};
	try {
		const provider = currentProvider();
		if (!provider) throw new Error('no DNS provider');
		const zones = await provider.zones();
		for (const c of changes)
			await (
				c.action === 'create'
					? takeOut(c, { provider, zones })
					: back(c, changes, { provider, zones, db })
			).then(
				(how) => {
					const name = nameOf(c);
					if (how === 'back') emit(`-- ${name}: back as it was`);
					if (how !== 'theirs') return;
					emit(`-- ${name}: changed by somebody else since, left as it is`);
					theirs.push(name);
				},
				(e: unknown) => failed(c, e)
			);
	} catch (e) {
		for (const c of changes) failed(c, e);
	}
	if (theirs.length)
		notify(
			'mail.dns',
			{
				key: 'theirs',
				severity: 'warning',
				title: say('mail_dns_theirs'),
				body: say('mail_dns_theirs_body', { records: listed(theirs) })
			},
			{ db }
		);
	const others = noted.filter((c) => !only(c));
	if (missing === null && others.length === 0) return forgetRemoval(db);
	setSetting('mail_dns_undo', [...others, ...left.reverse()], db);
	if (missing === null) return;
	const records = listed(left.map(nameOf));
	fire(
		'mail.dns',
		'undo',
		{
			severity: 'critical',
			title: say('mail_dns_undo'),
			body: say('mail_dns_undo_body', { records, error: missing })
		},
		{ db }
	);
	throw new RecordsLeft(records, missing);
}
const nameOf = (c: Undoable): string => `${about(c).type} ${about(c).name}`;
const listed = (names: string[]): string =>
	[...new Set(names)].slice(0, 10).join(', ') + (names.length > 10 ? '…' : '');

/** The hourly look: a removal or a write that was cut short, or whose way back found no provider. */
export const settleRemoval = (db: Db = getDb()): Promise<void> =>
	inMailTurnOrNot(async () => {
		if (!getSetting('mail_dns_undo', db) || runningJob(MAIL_JOB)) return;
		if (!getMail(db)) return forgetRemoval(db);
		await undoRemoval(db, (line) =>
			log.warn({ line }, 'mail: DNS records of a change that was cut short')
		).catch((err: unknown) =>
			log.warn({ err: errMessage(err) }, 'mail: DNS records not put back yet')
		);
	});
