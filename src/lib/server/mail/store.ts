// What the panel keeps of the mail server: its setting, the domains, the mailboxes (the hash of the
// password, never the password) and the aliases. The files of the mail server are made from this.
import { count } from 'drizzle-orm';
import { getDb, type Db, type DbOrTx } from '#lib/server/db/index.js';
import { mailAccount, mailAlias, mailDomain } from '#lib/server/db/schema.js';
import { hashPassword } from '#lib/server/security/password.js';
import { deleteSetting, getSetting, setSetting, type SettingValue } from '#lib/server/settings.js';
import { mailDomainOf } from '#lib/mail.js';
import type { MailRows } from './files.js';

export type MailSettings = SettingValue<'mail'>;
export const getMail = (db: DbOrTx = getDb()): MailSettings | undefined => getSetting('mail', db);

export function changeMail(patch: Partial<MailSettings>, db: DbOrTx = getDb()): void {
	const now = getMail(db);
	if (now) setSetting('mail', { ...now, ...patch }, db);
}

/** Forgets the mail server; with `data` its domains, mailboxes and aliases too. */
export function forgetMail(data: boolean, db: Db = getDb()): void {
	db.transaction((tx) => {
		if (data) {
			tx.delete(mailAlias).run();
			tx.delete(mailAccount).run();
			tx.delete(mailDomain).run();
		}
		deleteSetting('mail', tx);
	});
}

export const listAccounts = (db: DbOrTx = getDb()) =>
	db.select().from(mailAccount).orderBy(mailAccount.address).all();
export const countAccounts = (db: DbOrTx = getDb()): number =>
	db.select({ n: count() }).from(mailAccount).get()?.n ?? 0;

export const mailRows = (db: DbOrTx = getDb()): MailRows => ({
	accounts: listAccounts(db),
	aliases: db.select().from(mailAlias).orderBy(mailAlias.source).all()
});

/** Keeps the setting of a new mail server and its first mailbox, together or not at all. */
export async function setUpMail(
	input: { hostname: string; first: { address: string; password: string } | null },
	db: Db = getDb()
): Promise<void> {
	const { first } = input;
	const passwordHash = first ? await hashPassword(first.password) : '';
	const createdAt = new Date().toISOString();
	db.transaction((tx) => {
		if (first) {
			const domain = mailDomainOf(first.address);
			tx.insert(mailDomain).values({ domain, createdAt }).onConflictDoNothing().run();
			tx.insert(mailAccount)
				.values({ address: first.address, domain, passwordHash, createdAt })
				.run();
		}
		setSetting('mail', { hostname: input.hostname, enabled: true, cert: null }, tx);
	});
}
