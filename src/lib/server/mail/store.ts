// What the panel keeps of the mail server: its setting, the domains, the mailboxes (the hash of the
// password, never the password) and the aliases. The files of the mail server are made from this.
import { count, eq } from 'drizzle-orm';
import { generateKeyPair } from 'node:crypto';
import { promisify } from 'node:util';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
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
		deleteSetting('mail_score', tx);
	});
}

/** The oldest first: the first one gets the mail of `postmaster@`. */
export const listAccounts = (db: DbOrTx = getDb()) =>
	db.select().from(mailAccount).orderBy(mailAccount.createdAt, mailAccount.address).all();
export const listDomains = (db: DbOrTx = getDb()) =>
	db.select().from(mailDomain).orderBy(mailDomain.createdAt, mailDomain.domain).all();
export const listAliases = (db: DbOrTx = getDb()) =>
	db.select().from(mailAlias).orderBy(mailAlias.source).all();
export const countAccounts = (db: DbOrTx = getDb()): number =>
	db.select({ n: count() }).from(mailAccount).get()?.n ?? 0;

const newKeyPair = promisify(generateKeyPair);
/** Gives every domain without one its DKIM key. RSA 2048: some receivers cannot check a longer one. */
async function needDkimKeys(db: Db): Promise<void> {
	for (const { domain, dkimKeyEnc } of listDomains(db)) {
		if (dkimKeyEnc !== null) continue;
		const { privateKey } = await newKeyPair('rsa', { modulusLength: 2048 });
		const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
		db.update(mailDomain)
			.set({ dkimKeyEnc: encryptSecret(pem) })
			.where(eq(mailDomain.domain, domain))
			.run();
	}
}

export async function mailRows(db: Db = getDb()): Promise<MailRows> {
	await needDkimKeys(db);
	const relay = getMail(db)?.relay;
	return {
		relay: relay
			? {
					host: relay.host,
					port: relay.port,
					user: relay.user,
					password: decryptSecret(relay.passwordEnc)
				}
			: null,
		domains: listDomains(db).flatMap((d) =>
			d.dkimKeyEnc === null ? [] : [{ domain: d.domain, dkimKey: decryptSecret(d.dkimKeyEnc) }]
		),
		accounts: listAccounts(db),
		aliases: listAliases(db)
	};
}

/** All domains, mailboxes, aliases and the sending service as they are now; the answer puts them back. */
export function keepMailRows(db: Db): () => void {
	const [domains, accounts, aliases] = [listDomains(db), listAccounts(db), listAliases(db)];
	const relay = getMail(db)?.relay ?? null;
	return () =>
		db.transaction((tx) => {
			changeMail({ relay }, tx);
			tx.delete(mailAlias).run();
			tx.delete(mailAccount).run();
			tx.delete(mailDomain).run();
			if (domains.length) tx.insert(mailDomain).values(domains).run();
			if (accounts.length) tx.insert(mailAccount).values(accounts).run();
			if (aliases.length) tx.insert(mailAlias).values(aliases).run();
		});
}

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
