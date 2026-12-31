// What the panel keeps of the backup service: its setting and the servers that send their backups.
import { randomBytes } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { depotClient } from '#lib/server/db/schema.js';
import { deleteSetting, getSetting, setSetting, type SettingValue } from '#lib/server/settings.js';

type DepotSettings = SettingValue<'depot'>;
export type DepotClientRow = typeof depotClient.$inferSelect;
export type ClientLimits = Pick<DepotClientRow, 'name' | 'keepDays' | 'maxBytes' | 'quietDays'>;

export const getDepot = (db: Db = getDb()): DepotSettings | undefined => getSetting('depot', db);
export const saveDepot = (value: DepotSettings, db: Db = getDb()): void =>
	setSetting('depot', value, db);

export const listClients = (db: Db = getDb()): DepotClientRow[] =>
	db.select().from(depotClient).orderBy(asc(depotClient.createdAt), asc(depotClient.user)).all();
export const getClient = (user: string, db: Db = getDb()): DepotClientRow | undefined =>
	db.select().from(depotClient).where(eq(depotClient.user, user)).get();

/** Both passwords are made here: they travel in the connection code and nobody types them. */
export function insertClient(
	user: string,
	limits: ClientLimits,
	db: Db = getDb(),
	now = new Date()
): DepotClientRow {
	const secret = () => encryptSecret(randomBytes(24).toString('base64url'));
	return db
		.insert(depotClient)
		.values({
			user,
			...limits,
			secretEnc: secret(),
			passwordEnc: secret(),
			createdAt: now.toISOString()
		})
		.returning()
		.get();
}
export const changeClient = (
	user: string,
	patch: Partial<Omit<DepotClientRow, 'user'>>,
	db: Db = getDb()
): void => void db.update(depotClient).set(patch).where(eq(depotClient.user, user)).run();
/** Puts back a server whose removal did not go through. */
export const restoreClient = (row: DepotClientRow, db: Db = getDb()): void =>
	void db.insert(depotClient).values(row).onConflictDoNothing().run();
export const deleteClient = (user: string, db: Db = getDb()): void =>
	void db.delete(depotClient).where(eq(depotClient.user, user)).run();

export const secretsOfClient = (
	c: DepotClientRow
): { user: string; secret: string; password: string } => ({
	user: c.user,
	secret: decryptSecret(c.secretEnc),
	password: decryptSecret(c.passwordEnc)
});

export const forgetDepot = (db: Db = getDb()): void =>
	db.transaction((tx) => {
		tx.delete(depotClient).run();
		deleteSetting('depot', tx);
	});
