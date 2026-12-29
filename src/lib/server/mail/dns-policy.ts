// Which DMARC policies the panel made itself. A policy speaks for the whole domain, and one that reads
// like the panel's may be the owner's own: only a record the panel is known to have made, and that
// still says what it said, goes with the mail server.
import { plainTxt } from '#lib/server/dns/txt.js';
import type { Db } from '#lib/server/db/index.js';
import type { DnsRecord } from '#lib/server/dns/types.js';
import { getSetting, setSetting } from '#lib/server/settings.js';

const DMARC = /^v=dmarc1/i;
const made = (db: Db) => getSetting('mail_dmarc_made', db) ?? [];

/** Written down when the panel creates a record; any other kind is not of interest. */
export function notePolicy(r: DnsRecord, db: Db): void {
	const text = plainTxt(r.content);
	if (r.type !== 'TXT' || !DMARC.test(text)) return;
	setSetting('mail_dmarc_made', [...made(db), { id: r.id, text }].slice(-1000), db);
}
/** The same record under the id it got when it was put back. */
export function movePolicy(from: string, to: string, db: Db): void {
	if (made(db).some((p) => p.id === from))
		setSetting(
			'mail_dmarc_made',
			made(db).map((p) => (p.id === from ? { ...p, id: to } : p)),
			db
		);
}
export function madePolicy(db: Db): (r: DnsRecord) => boolean {
	const known = made(db);
	return (r) => known.some((p) => p.id === r.id && p.text === plainTxt(r.content));
}
