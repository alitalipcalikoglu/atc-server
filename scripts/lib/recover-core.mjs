// What scripts/recover.mjs changes in the panel's database, apart from the prompts and services, so
// it can be tested against a real one.
import argon2 from 'argon2';

import {
	checkPasswordPolicy,
	PASSWORD_MAX,
	PASSWORD_MIN
} from '../../src/lib/shared/password-policy.ts';
import { say } from './lang.mjs';

/** What the panel says for each, in the words of a terminal. */
const PASSWORD_PROBLEMS = {
	too_short: say(
		`Parola en az ${PASSWORD_MIN} karakter olmalı.`,
		`The password needs at least ${PASSWORD_MIN} characters.`
	),
	too_long: say(
		`Parola en çok ${PASSWORD_MAX} karakter olabilir.`,
		`The password can have at most ${PASSWORD_MAX} characters.`
	),
	contains_username: say(
		'Parola kullanıcı adını içeremez.',
		'The password must not contain the user name.'
	),
	common: say(
		'Bu parola çok yaygın; başka bir parola seçin.',
		'This password is too common; pick another one.'
	)
};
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
		throw new Error(
			say(
				'Henüz kullanıcı yok: panelin kurulum sihirbazı tamamlanmamış.',
				'There is no user yet: the setup wizard of the panel was not finished.'
			)
		);
	const user = name
		? users.find((u) => u.username === name)
		: users.length === 1
			? users[0]
			: undefined;
	if (user) return user;
	const names = users.map((u) => u.username).join(', ');
	throw new Error(
		name
			? say(
					`"${name}" adında kullanıcı yok. Kullanıcılar: ${names}`,
					`There is no user "${name}". Users: ${names}`
				)
			: say(`Kullanıcı seçin: ${names}`, `Pick a user: ${names}`)
	);
}

/** @type {(db: Db, action: string, target: string) => unknown} */
export const note = (db, action, target) =>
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
 * The `unlock` command: the locks end and the audit log says that root ended them. The other
 * recovery commands left their line; this one and the change of key did not.
 * @param {Db} db
 */
export function unlock(db) {
	db.transaction(() => {
		clearLocks(db);
		note(db, 'account.recover.unlock', 'locks');
	})();
}

/**
 * The audit line of a change of the encryption key (`new-key`).
 * @param {Db} db
 * @param {number} changed stored secrets written again with the new key
 */
export function noteKeyChange(db, changed) {
	note(db, 'account.recover.key', `${changed} secrets`);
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
 * Whoever got into the account may have left a passkey of their own, which no password ends. A
 * database the new panel has not opened yet lacks the table.
 * @param {Db} db
 * @param {User} user
 */
function dropPasskeys(db, user) {
	const there = db
		.prepare(`select 1 from sqlite_master where type = 'table' and name = 'passkey'`)
		.get();
	if (there) db.prepare('delete from passkey where user_id = ?').run(user.id);
}

/**
 * A new password; every session of the account ends and its passkeys go.
 * @param {Db} db
 * @param {User} user
 * @param {string} password
 */
export async function setPassword(db, user, password) {
	// the rules of the panel's own form, from the same function
	const problem = checkPasswordPolicy(password, user.username);
	if (problem)
		throw new Error(
			`${PASSWORD_PROBLEMS[problem]} ${say('Hiçbir şey değişmedi.', 'Nothing was changed.')}`
		);
	const hash = await argon2.hash(password, HASH);
	db.transaction(() => {
		db.prepare('update user set password_hash = ?, updated_at = ? where id = ?').run(
			hash,
			new Date().toISOString(),
			user.id
		);
		db.prepare('delete from session where user_id = ?').run(user.id);
		dropPasskeys(db, user);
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

/**
 * The ports sshd listens on: what it says itself (`sshd -T`), and when it cannot say (a
 * configuration it refuses), what its files name, with 22 for one that names none.
 * @param {string | null} said the output of `sshd -T`, null when it failed
 * @param {string} files the text of sshd_config and its parts
 * @returns {string[]}
 */
export function sshPorts(said, files) {
	const from = (/** @type {string} */ text, /** @type {RegExp} */ pattern) =>
		[...text.matchAll(pattern)].map((m) => m[1]);
	const ports =
		said !== null
			? from(said, /^(?:port |listenaddress .*:)(\d+)/gim)
			: from(files, /^\s*Port\s+(\d+)/gim);
	return [...new Set(ports.length ? ports : ['22'])];
}

/**
 * After "VPN only" was taken off the panel: the rule is in the database, but what closes the door is
 * Caddy's configuration, which the panel loads through the agent. With the agent down the 403
 * stayed and the command said "removed". Looks through Caddy, starts the agent
 * when it is what is missing, and says so when the door is still closed.
 * @param {{ status: () => Promise<number | null>, agentActive: () => boolean,
 *   restartAgent: () => void, restartPanel: () => void, wait: (ms: number) => Promise<void>,
 *   tries?: number }} deps `status`: the HTTP status of the panel's address asked from this server
 * @returns {Promise<'open' | 'closed' | 'unknown'>}
 */
export async function panelDoor(deps) {
	/** @returns {Promise<'open' | 'closed' | 'unknown'>} */
	const look = async () => {
		let code = null;
		for (let i = 0; i < (deps.tries ?? 30); i++) {
			code = await deps.status();
			if (code !== null && code !== 403) return 'open';
			await deps.wait(1000);
		}
		return code === null ? 'unknown' : 'closed';
	};
	let door = await look();
	if (door === 'closed' && !deps.agentActive()) {
		deps.restartAgent();
		deps.restartPanel();
		door = await look();
	}
	return door;
}
