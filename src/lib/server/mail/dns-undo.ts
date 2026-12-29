// The way back of a removal of the mail server's DNS records. What is about to change is written down
// first; while the mail server is still there, records that went are put back: after a provider that
// refused half way, after a container that could not be removed, and after a panel that stopped in
// between (the hourly look finds the note). What somebody else changed since is never written over.
import { getDb, type Db } from '#lib/server/db/index.js';
import { currentProvider, zoneOf } from '#lib/server/dns/provider.js';
import type { DnsProvider, DnsRecord, DnsZone, NewRecord } from '#lib/server/dns/types.js';
import { log } from '#lib/server/log.js';
import { runningJob } from '#lib/server/platform/jobs.js';
import { deleteSetting, getSetting, setSetting } from '#lib/server/settings.js';
import { errMessage } from '#lib/shared/error-message.js';
import { fire, notify, resolve } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import { hostOf, plainTxt, type Change } from './dns-plan.js';
import { movePolicy } from './dns-policy.js';
import { getMail } from './store.js';
import { inMailTurnOrNot, MAIL_JOB } from './turn.js';

type Removed = Exclude<Change, { action: 'create' }>;
/**
 * A change of a removal: what it took (`from`) and what it wrote in its place (`record`). `beside`:
 * the ids of what stood at the name then; another record there is somebody else's.
 */
export type Undoable = {
	action: Removed['action'];
	id: string;
	from: DnsRecord;
	record?: NewRecord;
	beside?: string[];
};

/** One that is still to be put back from before stays: with what the record was at first. */
export function noteRemoval(changes: Undoable[], db: Db): void {
	const open = new Map((getSetting('mail_dns_undo', db) ?? []).map((c) => [c.id, c]));
	const all = changes.map((c) => ({ ...c, from: open.get(c.id)?.from ?? c.from }));
	const now = new Set(changes.map((c) => c.id));
	setSetting('mail_dns_undo', [...[...open.values()].filter((c) => !now.has(c.id)), ...all], db);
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

type Outcome = 'there' | 'back' | 'theirs';
/**
 * One record as it was; asked for first, so that doing it twice does no harm. 'theirs': somebody
 * changed the record or put another in its place since, and that stays.
 */
async function back(
	c: Undoable,
	all: readonly Undoable[],
	{ provider, zones, db }: { provider: DnsProvider; zones: DnsZone[]; db: Db }
): Promise<Outcome> {
	const zone = zoneOf(c.from.name, zones);
	// taken out of the account, or a token that no longer sees it: it may come back
	if (!zone) throw new Error(`the DNS provider does not list the zone of ${c.from.name}`);
	const there = await provider.records(zone, c.from.name);
	if (there.some((r) => same(r, c.from))) return 'there';
	const now = there.find((r) => r.id === c.id);
	if (c.action === 'update' || now) {
		if (!now || !c.record || !same(now, c.record)) return 'theirs';
		await provider.update(zone, c.id, asWas(c.from));
		return 'back';
	}
	const ours = (r: DnsRecord) =>
		c.beside?.includes(r.id) || all.some((o) => o.from.name === r.name && same(r, o.from));
	if (there.some((r) => kindOf(r) === kindOf(c.from) && !ours(r))) return 'theirs';
	const made = await provider.create(zone, asWas(c.from));
	movePolicy(c.id, made.id, db);
	return 'back';
}

/**
 * Puts back what the noted removal took; what is still missing stays noted. The owner is told when
 * that is so, and of each record that was left as somebody else made it.
 */
export async function undoRemoval(db: Db, emit: (line: string) => void): Promise<void> {
	const changes = getSetting<'mail_dns_undo'>('mail_dns_undo', db);
	if (!changes) return;
	const left: Undoable[] = [];
	const theirs: string[] = [];
	let missing: string | null = null;
	const failed = (c: Undoable, e: unknown) => {
		missing = errMessage(e);
		left.push(c);
		emit(`!! ${c.from.type} ${c.from.name}: ${missing}`);
	};
	try {
		const provider = currentProvider();
		if (!provider) throw new Error('no DNS provider');
		const zones = await provider.zones();
		for (const c of changes)
			await back(c, changes, { provider, zones, db }).then(
				(how) => {
					const name = `${c.from.type} ${c.from.name}`;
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
	if (missing === null) return forgetRemoval(db);
	setSetting('mail_dns_undo', left, db);
	const records = listed(left.map((c) => `${c.from.type} ${c.from.name}`));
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
	throw new Error(missing);
}
const listed = (names: string[]): string =>
	[...new Set(names)].slice(0, 10).join(', ') + (names.length > 10 ? '…' : '');

/** The hourly look: a removal that was cut short, or whose way back found no provider. */
export const settleRemoval = (db: Db = getDb()): Promise<void> =>
	inMailTurnOrNot(async () => {
		if (!getSetting('mail_dns_undo', db) || runningJob(MAIL_JOB)) return;
		if (!getMail(db)) return forgetRemoval(db);
		await undoRemoval(db, (line) => log.warn({ line }, 'mail: DNS records of a cut removal')).catch(
			(err: unknown) => log.warn({ err: errMessage(err) }, 'mail: DNS records not put back yet')
		);
	});
