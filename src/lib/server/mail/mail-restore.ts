// How the mail server's records come back from a backup of the panel's records.
import type { PanelPartOf } from '#lib/server/backup/panel-part.js';
import { eq, notInArray } from 'drizzle-orm';
import { followMailRows } from '#lib/server/mail/edit.js';
import { applyCaddy } from '#lib/server/caddy/load.js';
import { errMessage } from '#lib/shared/error-message.js';
import type { Archive } from '#lib/server/backup/archive.js';
import type { DbOrTx } from '#lib/server/db/index.js';
import * as m from '#lib/paraglide/messages.js';
import { mailDomain, mailAccount, mailAlias } from '#lib/server/db/schema.js';
import { deleteSetting, getSetting, setSetting } from '#lib/server/settings.js';

export const mailPart: PanelPartOf = {
	tables: [
		{ table: mailDomain, key: mailDomain.domain },
		// after the domains they belong to
		{ table: mailAccount, key: mailAccount.address },
		{ table: mailAlias, key: mailAlias.source }
	],
	settings: ['mail', 'mail_boxes_left'],
	copy: (archive, t) => restoreMail(archive, t, false),
	follow: async (db, emit) => {
		await followMailRows(db);
		// the names Caddy answers for the domains
		await applyCaddy(db).catch((e: unknown) => emit(`!! Caddy: ${errMessage(e)}`));
	}
};

/**
 * The domains, mailboxes and aliases of the mail server. `server`: the stack with the mail comes
 * back, so its setting does too and the records are those of the backup, no more: a mailbox made
 * since has no mail in the volume that was put back (before: it stayed). Without it the
 * records of the backup are added to those here, and wait for a new set-up when there is none.
 */
export function restoreMail(archive: Archive, t: DbOrTx, server: boolean): string[] {
	const left: string[] = [];
	if (server) {
		const domains = archive.db.select({ d: mailDomain.domain }).from(mailDomain).all();
		t.delete(mailAlias).run();
		t.delete(mailAccount).run();
		t.delete(mailDomain)
			.where(
				notInArray(
					mailDomain.domain,
					domains.map((r) => r.d)
				)
			)
			.run();
		// what is still to be deleted is what was so at the backup: that mail is in the volume again
		const mine = archive.db.select({ a: mailAccount.address }).from(mailAccount).all();
		const left = (getSetting('mail_boxes_left', archive.db) ?? []).filter(
			(address) => !mine.some((r) => r.a === address)
		);
		if (left.length) setSetting('mail_boxes_left', left, t);
		else deleteSetting('mail_boxes_left', t);
	}
	for (const row of archive.db.select().from(mailDomain).all()) {
		const here = t.select().from(mailDomain).where(eq(mailDomain.domain, row.domain)).get();
		// the DNS record of the domain says the key this server signs with: that one stays
		const dkimKeyEnc =
			here?.dkimKeyEnc ?? (row.dkimKeyEnc === null ? null : archive.secret(row.dkimKeyEnc));
		const value = { ...row, dkimKeyEnc };
		t.insert(mailDomain)
			.values(value)
			.onConflictDoUpdate({ target: mailDomain.domain, set: value })
			.run();
	}
	for (const row of archive.db.select().from(mailAccount).all()) {
		// an address is a mailbox or an alias
		t.delete(mailAlias).where(eq(mailAlias.source, row.address)).run();
		t.insert(mailAccount)
			.values(row)
			.onConflictDoUpdate({ target: mailAccount.address, set: row })
			.run();
	}
	for (const row of archive.db.select().from(mailAlias).all()) {
		if (t.select().from(mailAccount).where(eq(mailAccount.address, row.source)).get()) {
			left.push(m.restore_missing_alias({ name: row.source }));
			continue;
		}
		t.insert(mailAlias)
			.values(row)
			.onConflictDoUpdate({ target: mailAlias.source, set: row })
			.run();
	}
	const saved = getSetting('mail', archive.db);
	const here = getSetting('mail', t);
	if (!saved || !(server || here)) return left;
	const relay = saved.relay
		? { ...saved.relay, passwordEnc: archive.secret(saved.relay.passwordEnc) }
		: null;
	if (server)
		setSetting('mail', { hostname: saved.hostname, enabled: saved.enabled, cert: null, relay }, t);
	// The records alone are added to those here, as the page says: what the backup does not have is
	// left as it is, the sending service too. Without it a server that may not send by itself would
	// stop sending because a mailbox was brought back
	else if (here && relay) setSetting('mail', { ...here, relay }, t);
	return left;
}
