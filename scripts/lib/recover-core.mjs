// What scripts/recover.mjs changes in the panel's database, apart from the prompts and services, so
// it can be tested against a real one.
import argon2 from 'argon2';

/** The same as the panel's own (src/lib/server/security/password.ts). */
export const PASSWORD = { min: 12, max: 128 };
/** @type {import('argon2').HashOptions} */
const HASH = {
	type: /** @type {2} */ (argon2.argon2id),
	memoryCost: 65536,
	timeCost: 3,
	parallelism: 1
};

/**
 * @typedef {import('better-sqlite3').Database} Db
 * @typedef {{ id: number, username: string, totp: number }} User
 */

/**
 * The account to work on: the named one, or the only one there is.
 * @param {Db} db
 * @param {string} [name]
 * @returns {User}
 */
export function findUser(db, name) {
	const users = /** @type {User[]} */ (
		db.prepare('select id, username, totp_enabled as totp from user order by id').all()
	);
	if (!users.length)
		throw new Error('Henüz kullanıcı yok: panelin kurulum sihirbazı tamamlanmamış.');
	const user = name
		? users.find((u) => u.username === name)
		: users.length === 1
			? users[0]
			: undefined;
	if (user) return user;
	const names = users.map((u) => u.username).join(', ');
	throw new Error(
		name ? `"${name}" adında kullanıcı yok. Kullanıcılar: ${names}` : `Kullanıcı seçin: ${names}`
	);
}

/** @type {(db: Db, action: string, target: string) => unknown} */
const note = (db, action, target) =>
	db
		.prepare('insert into audit_log (at, actor, action, target) values (?, ?, ?, ?)')
		.run(new Date().toISOString(), 'root', action, target);

/**
 * Ends the locks kept in the database (wrong two-step codes over a day); the others live in the
 * panel's memory and end with its restart. A database the new panel has not opened yet lacks them.
 * @param {Db} db
 */
export function clearLocks(db) {
	const there = db
		.prepare(`select 1 from sqlite_master where type = 'table' and name = 'second_factor_lock'`)
		.get();
	if (there) db.prepare('delete from second_factor_lock').run();
}

/**
 * A sign-in begun before the change does not end in a session (user.auth_version of the panel). A
 * database the new panel has not opened yet lacks the column.
 * @param {Db} db
 * @param {User} user
 */
function newAuthVersion(db, user) {
	const there = db.prepare(`select 1 from pragma_table_info('user') where name = 'auth_version'`);
	if (there.get())
		db.prepare('update user set auth_version = auth_version + 1 where id = ?').run(user.id);
}

/**
 * A new password; every session of the account ends.
 * @param {Db} db
 * @param {User} user
 * @param {string} password
 */
export async function setPassword(db, user, password) {
	if (password.length < PASSWORD.min || password.length > PASSWORD.max)
		throw new Error(`Parola ${PASSWORD.min}-${PASSWORD.max} karakter olmalı.`);
	const hash = await argon2.hash(password, HASH);
	db.transaction(() => {
		db.prepare('update user set password_hash = ?, updated_at = ? where id = ?').run(
			hash,
			new Date().toISOString(),
			user.id
		);
		db.prepare('delete from session where user_id = ?').run(user.id);
		newAuthVersion(db, user);
		clearLocks(db);
		note(db, 'account.recover.password', user.username);
	})();
}

/**
 * The password alone signs in again, until two-step sign-in is set up anew.
 * @param {Db} db
 * @param {User} user
 */
export function disableTwoFactor(db, user) {
	db.transaction(() => {
		db.prepare(
			`update user set totp_enabled = 0, totp_secret_enc = null, totp_last_counter = null,
			 recovery_codes = null, updated_at = ? where id = ?`
		).run(new Date().toISOString(), user.id);
		newAuthVersion(db, user);
		clearLocks(db);
		note(db, 'account.recover.totp', user.username);
	})();
}

/**
 * Takes the panel and SSH out of "VPN only"; returns which of the two were in it.
 * @param {Db} db
 * @returns {string[]}
 */
export function openAccess(db) {
	return db.transaction(() => {
		const kinds = /** @type {string[]} */ (
			db
				.prepare(`select kind from vpn_rule where kind in ('panel', 'ssh') order by kind`)
				.pluck()
				.all()
		);
		db.prepare(`delete from vpn_rule where kind in ('panel', 'ssh')`).run();
		if (kinds.length) note(db, 'account.recover.vpn', kinds.join(', '));
		return kinds;
	})();
}
