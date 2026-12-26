// What the panel keeps of the mail server: its setting, the domains, the mailboxes (the hash of the
// password, never the password) and the aliases. The files of the mail server are made from this.
import { and, count, eq, isNull } from 'drizzle-orm';
import { generateKeyPair } from 'node:crypto';
import { promisify } from 'node:util';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { getDb, type Db, type DbOrTx } from '#lib/server/db/index.js';
import { mailAccount, mailAlias, mailDomain } from '#lib/server/db/schema.js';
import { hashPassword } from '#lib/server/security/password.js';
import { deleteSetting, getSetting, setSetting, type SettingValue } from '#lib/server/settings.js';
import { mailDomainOf } from '#lib/mail.js';
import * as m from '#lib/paraglide/messages.js';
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
			// their volume went as a whole
			deleteSetting('mail_boxes_left', tx);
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
			// made by two at once, the first one kept is the key of both: they read it after this
			.where(and(eq(mailDomain.domain, domain), isNull(mailDomain.dkimKeyEnc)))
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

type Rows = { domains: MailDomain[]; accounts: MailAccount[]; aliases: MailAlias[] };
type MailDomain = typeof mailDomain.$inferSelect;
type MailAccount = typeof mailAccount.$inferSelect;
type MailAlias = typeof mailAlias.$inferSelect;
const allRows = (db: DbOrTx): Rows => ({
	domains: listDomains(db),
	accounts: listAccounts(db),
	aliases: listAliases(db)
});
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
/** The key of a domain is made beside the changes, and never taken back: its DNS record names it. */
const withoutKey = (d: MailDomain | undefined) => d && { ...d, dkimKeyEnc: null };

/** What a change did to the rows of one table: each row before and after it (undefined: not there). */
function changed<T>(before: T[], after: T[], key: (r: T) => string) {
	const [was, is] = [before, after].map((rows) => new Map(rows.map((r) => [key(r), r])));
	return [...new Set([...was.keys(), ...is.keys()])]
		.map((k) => ({ key: k, before: was.get(k), after: is.get(k) }))
		.filter((c) => !same(c.before, c.after));
}

/**
 * Makes a change of the records; the answer takes back this change and nothing else. What somebody
 * else wrote meanwhile (a restore, the key of a domain) stays: before, the whole of the records was
 * put back as it had been (review 2026-12-26).
 */
export function changeMailRows(db: Db, work: () => void): () => void {
	const [before, relayBefore] = [allRows(db), getMail(db)?.relay ?? null];
	work();
	const [after, relayAfter] = [allRows(db), getMail(db)?.relay ?? null];
	const domains = changed(before.domains, after.domains, (d) => d.domain);
	const accounts = changed(before.accounts, after.accounts, (a) => a.address);
	const aliases = changed(before.aliases, after.aliases, (a) => a.source);
	return () =>
		db.transaction((tx) => {
			const now = allRows(tx);
			if (!same(relayBefore, relayAfter) && same(getMail(tx)?.relay ?? null, relayAfter))
				changeMail({ relay: relayBefore }, tx);
			// the domains first where rows come back to them, last where they go
			for (const c of domains) {
				const here = now.domains.find((d) => d.domain === c.key);
				if (c.before && same(withoutKey(here), withoutKey(c.after)))
					tx.insert(mailDomain)
						.values(c.before)
						.onConflictDoUpdate({
							target: mailDomain.domain,
							set: { ...c.before, dkimKeyEnc: here?.dkimKeyEnc ?? c.before.dkimKeyEnc }
						})
						.run();
			}
			for (const c of accounts) {
				const here = now.accounts.find((a) => a.address === c.key);
				if (!same(here, c.after)) continue;
				tx.delete(mailAccount).where(eq(mailAccount.address, c.key)).run();
				if (c.before) tx.insert(mailAccount).values(c.before).run();
			}
			for (const c of aliases) {
				const here = now.aliases.find((a) => a.source === c.key);
				if (!same(here, c.after)) continue;
				tx.delete(mailAlias).where(eq(mailAlias.source, c.key)).run();
				if (c.before) tx.insert(mailAlias).values(c.before).run();
			}
			for (const c of domains) if (!c.before) dropEmptyDomain(c.key, tx);
		});
}

/** A domain somebody has given a mailbox or an alias meanwhile stays. */
function dropEmptyDomain(domain: string, db: DbOrTx): void {
	const used = [...listAccounts(db), ...listAliases(db)].some((r) => r.domain === domain);
	if (!used) db.delete(mailDomain).where(eq(mailDomain.domain, domain)).run();
}

/** Mailboxes that are gone while their mail is still on the disk: their addresses are not given anew. */
export const boxesLeft = (db: DbOrTx = getDb()): string[] =>
	getSetting('mail_boxes_left', db) ?? [];
export function noteBoxLeft(address: string, left: boolean, db: DbOrTx = getDb()): void {
	const others = boxesLeft(db).filter((a) => a !== address);
	if (left || others.length)
		setSetting('mail_boxes_left', left ? [...others, address] : others, db);
	else deleteSetting('mail_boxes_left', db);
}

/**
 * Keeps the setting of a new mail server and its first mailbox, together or not at all. The answer
 * takes back what was made here: what an earlier removal kept (domains with their keys) stays.
 */
export async function setUpMail(
	input: { hostname: string; first: { address: string; password: string } | null },
	db: Db = getDb()
): Promise<() => void> {
	const { first } = input;
	const passwordHash = first ? await hashPassword(first.password) : '';
	const createdAt = new Date().toISOString();
	return db.transaction((tx) => {
		// looked at here once more: a second set-up may have come between the form and this
		if (getMail(tx) || (first && countAccounts(tx) > 0)) throw new Error(m.mail_error_exists());
		if (first && boxesLeft(tx).includes(first.address))
			throw new Error(m.mail_error_address_removing({ address: first.address }));
		const domain = first ? mailDomainOf(first.address) : '';
		const known = listDomains(tx).some((d) => d.domain === domain);
		if (first) {
			tx.insert(mailDomain).values({ domain, createdAt }).onConflictDoNothing().run();
			tx.insert(mailAccount)
				.values({ address: first.address, domain, passwordHash, createdAt })
				.run();
		}
		setSetting('mail', { hostname: input.hostname, enabled: true, cert: null }, tx);
		return () =>
			db.transaction((back) => {
				if (first) back.delete(mailAccount).where(eq(mailAccount.address, first.address)).run();
				if (first && !known) dropEmptyDomain(domain, back);
				deleteSetting('mail', back);
				deleteSetting('mail_score', back);
			});
	});
}
