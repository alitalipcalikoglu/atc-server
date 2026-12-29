// The way back of a removal of the mail server's DNS records. What is about to change is written down
// first; while the mail server is still there, records that went are put back: after a provider that
// refused half way, after a container that could not be removed, and after a panel that stopped in
// between (the hourly look finds the note).
import { getDb, type Db } from '#lib/server/db/index.js';
import { currentProvider, zoneOf } from '#lib/server/dns/provider.js';
import type { DnsProvider, DnsRecord, DnsZone, NewRecord } from '#lib/server/dns/types.js';
import { log } from '#lib/server/log.js';
import { runningJob } from '#lib/server/platform/jobs.js';
import { deleteSetting, getSetting, setSetting } from '#lib/server/settings.js';
import { errMessage } from '#lib/shared/error-message.js';
import type { Change } from './dns-plan.js';
import { getMail } from './store.js';
import { inMailTurnOrNot, MAIL_JOB } from './turn.js';

/** The changes of a removal: nothing is made by one. */
export type Undoable = Exclude<Change, { action: 'create' }>;

export const noteRemoval = (changes: Undoable[], db: Db): void =>
	setSetting('mail_dns_undo', changes, db);
/** The mail server is gone, or its records are back. */
export const forgetRemoval = (db: Db): void => deleteSetting('mail_dns_undo', db);

const asWas = (r: DnsRecord): NewRecord => ({
	type: r.type as NewRecord['type'],
	name: r.name,
	content: r.content,
	proxied: r.proxied,
	...(r.priority === undefined ? {} : { priority: r.priority })
});
const same = (a: DnsRecord, b: DnsRecord): boolean =>
	a.type === b.type && a.content === b.content && a.priority === b.priority;

/** One record as it was; asked for first, so that doing it twice does no harm. */
async function back(c: Undoable, provider: DnsProvider, zones: DnsZone[]): Promise<boolean> {
	const zone = zoneOf(c.from.name, zones);
	if (!zone) return false;
	const there = await provider.records(zone, c.from.name);
	if (there.some((r) => same(r, c.from))) return false;
	const changed = there.find((r) => r.id === c.id);
	if (changed) await provider.update(zone, c.id, asWas(c.from));
	else await provider.create(zone, asWas(c.from));
	return true;
}

/** Puts back what the noted removal took; the note stays while a record is still missing. */
export async function undoRemoval(db: Db, emit: (line: string) => void): Promise<void> {
	const changes = getSetting('mail_dns_undo', db);
	if (!changes) return;
	const provider = currentProvider();
	if (!provider) throw new Error('no DNS provider');
	const zones = await provider.zones();
	let missing: string | null = null;
	for (const c of changes as Undoable[])
		await back(c, provider, zones).then(
			(done) => done && emit(`-- ${c.from.type} ${c.from.name}: back as it was`),
			(e: unknown) => {
				missing = errMessage(e);
				emit(`!! ${c.from.type} ${c.from.name}: ${missing}`);
			}
		);
	if (missing !== null) throw new Error(missing);
	forgetRemoval(db);
}

/** The hourly look: a removal that was cut short, or whose way back found no provider. */
export const settleRemoval = (db: Db = getDb()): Promise<void> =>
	inMailTurnOrNot(async () => {
		if (!getSetting('mail_dns_undo', db) || runningJob(MAIL_JOB)) return;
		if (!getMail(db)) return forgetRemoval(db);
		await undoRemoval(db, (line) => log.warn({ line }, 'mail: DNS records of a cut removal')).catch(
			(err: unknown) => log.warn({ err: errMessage(err) }, 'mail: DNS records not put back yet')
		);
	});
