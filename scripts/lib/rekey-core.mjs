// Changes APP_KEY, the key every secret in the panel's database is encrypted with. The panel is
// stopped meanwhile. Order, so that a power cut at any point can be finished by running it again:
// the new configuration is written beside the old one, the database is changed in one transaction,
// then the new configuration takes the old one's place.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import {
	closeSync,
	existsSync,
	fsyncSync,
	openSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
	fchownSync
} from 'node:fs';
import { dirname } from 'node:path';
import { parseEnvFile } from './env.mjs';
import { say } from './lang.mjs';

/** The form src/lib/server/crypto.ts writes, also inside JSON. */
const SECRET = /v1:[A-Za-z0-9+/]{16}:[A-Za-z0-9+/]{22}==:[A-Za-z0-9+/]*={0,2}/g;

/** @param {string} value @param {string} key @returns {string | null} */
export function open(value, key) {
	const [, iv, tag, ct] = value.split(':');
	try {
		const d = createDecipheriv(
			'aes-256-gcm',
			Buffer.from(key, 'base64'),
			Buffer.from(iv, 'base64')
		);
		d.setAuthTag(Buffer.from(tag, 'base64'));
		return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8');
	} catch {
		return null;
	}
}

/** @param {string} plain @param {string} key */
export function seal(plain, key) {
	const iv = randomBytes(12);
	const c = createCipheriv('aes-256-gcm', Buffer.from(key, 'base64'), iv);
	const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
	return `v1:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${ct.toString('base64')}`;
}

const q = (/** @type {string} */ name) => `"${name.replaceAll('"', '""')}"`;

/**
 * Calls `each` with every secret of the database and writes back what it returns (null: left as it
 * is). Every text column of every table is looked at, so a table added later is not forgotten.
 * @param {import('better-sqlite3').Database} db
 * @param {(secret: string, where: string) => string | null} each
 */
function walk(db, each) {
	const tables = /** @type {{ name: string }[]} */ (
		db
			.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%'")
			.all()
	);
	for (const { name: table } of tables) {
		const columns = /** @type {{ name: string, pk: number }[]} */ (
			db.prepare(`pragma table_info(${q(table)})`).all()
		);
		for (const { name: column } of columns) {
			const rows = /** @type {{ id: number, v: string }[]} */ (
				db
					.prepare(
						`select rowid as id, ${q(column)} as v from ${q(table)}
						 where typeof(${q(column)}) = 'text' and instr(${q(column)}, 'v1:') > 0`
					)
					.all()
			);
			const write = db.prepare(`update ${q(table)} set ${q(column)} = ? where rowid = ?`);
			for (const { id, v } of rows) {
				const next = v.replace(SECRET, (s) => each(s, `${table}.${column}`) ?? s);
				if (next !== v) write.run(next, id);
			}
		}
	}
}

/**
 * How many secrets the database holds, whatever key they were written with.
 * @param {import('better-sqlite3').Database} db
 */
export function countSecrets(db) {
	let n = 0;
	walk(db, () => {
		n++;
		return null;
	});
	return n;
}

/** @param {string} file @param {string} text @param {import('node:fs').Stats} like */
function writeDurable(file, text, like) {
	rmSync(file, { force: true });
	const fd = openSync(file, 'wx', like.mode & 0o777);
	try {
		fchownSync(fd, like.uid, like.gid);
		writeFileSync(fd, text);
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
	// the new file's name is in the folder too: without it a power cut loses the only new key
	syncFolder(dirname(file));
}
/** @param {string} dir */
function syncFolder(dir) {
	const fd = openSync(dir, 'r');
	try {
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
}
/** @param {string} from @param {string} to */
function renameDurable(from, to) {
	renameSync(from, to);
	syncFolder(dirname(to));
}

/** @param {string} envFile @returns {boolean} a key change is half done: the next run finishes it */
export const keyChangePending = (envFile) => existsSync(`${envFile}.new-key`);

/**
 * Writes every secret the old key opens again with the new one, in one transaction.
 * @param {import('better-sqlite3').Database} db
 * @param {string} old
 * @param {string} key
 * @returns {{ changed: number, unreadable: string[] }} `unreadable`: where secrets lie that the old
 * key did not open; they are left as they are
 */
export function resealAll(db, old, key) {
	let changed = 0;
	/** @type {Set<string>} */
	const unreadable = new Set();
	db.pragma('synchronous = FULL');
	// what a page held before is overwritten, not left in the file
	db.pragma('secure_delete = ON');
	db.transaction(() => {
		walk(db, (s, where) => {
			const plain = open(s, old);
			if (plain === null) {
				unreadable.add(where);
				return null;
			}
			const sealed = seal(plain, key);
			if (open(sealed, key) !== plain)
				throw new Error(say('Şifreleme denetimi geçmedi.', 'The check of the encryption failed.'));
			changed++;
			return sealed;
		});
	}).immediate();
	return { changed, unreadable: [...unreadable] };
}

/**
 * How many secrets a database holds and how many of them a key opens.
 * @param {import('better-sqlite3').Database} db
 * @param {string | null} key
 */
export function secretsOpened(db, key) {
	let total = 0;
	let opened = 0;
	walk(db, (s) => {
		total++;
		if (key && open(s, key) !== null) opened++;
		return null;
	});
	return { total, opened };
}

/**
 * After the key changed: the copies of the database that lie on this server without a key of their
 * own (those taken before updates, the one of the nightly backup) are written with the new key too.
 * Left with the old one, the newest of them was what `restore --latest` picked, and the panel came
 * back healthy with every secret unreadable. A copy that cannot be opened is
 * named and left: it is a copy.
 * @param {typeof import('better-sqlite3')} Database
 * @param {string[]} files
 * @param {string} old
 * @param {string} key
 * @returns {{ done: string[], failed: string[] }}
 */
export function resealCopies(Database, files, old, key) {
	const done = [];
	const failed = [];
	for (const file of files) {
		let db;
		try {
			db = new Database(file, { fileMustExist: true });
			db.pragma('busy_timeout = 10000');
			if (resealAll(db, old, key).changed > 0) {
				db.pragma('wal_checkpoint(TRUNCATE)');
				done.push(file);
			}
		} catch {
			failed.push(file);
		} finally {
			db?.close();
		}
	}
	return { done, failed };
}

/**
 * Ends a key change that was cut between the database and the file: when the database holds
 * secrets of the waiting key, that key takes its place; when it holds none, the change never
 * reached the database and the waiting file goes. Run before every start of the panel
 * (scripts/finish-key.mjs): started with the old key over a database of the new one, the panel
 * opened no secret and wrote new ones with the wrong key.
 * @param {import('better-sqlite3').Database} db
 * @param {string} envFile
 * @returns {{ pending: boolean, finished: boolean, byNext: number }}
 */
export function finishKeyChange(db, envFile) {
	const pending = `${envFile}.new-key`;
	if (!existsSync(pending)) return { pending: false, finished: false, byNext: 0 };
	const next = parseEnvFile(readFileSync(pending, 'utf8')).APP_KEY ?? '';
	let byNext = 0;
	walk(db, (s) => {
		if (open(s, next) !== null) byNext++;
		return null;
	});
	if (byNext > 0) renameDurable(pending, envFile);
	else rmSync(pending);
	return { pending: true, finished: byNext > 0, byNext };
}

/**
 * @param {import('better-sqlite3').Database} db
 * @param {string} envFile
 * @param {{ beforeSwitch?: () => void }} [hooks] for the tests: a cut between database and file
 * @returns {{ changed: number, unreadable: string[], finished: boolean }} `finished`: an earlier,
 * interrupted run was completed; `unreadable`: secrets the old key did not open, left alone
 */
export function changeKey(db, envFile, hooks = {}) {
	const pending = `${envFile}.new-key`;
	const text = readFileSync(envFile, 'utf8');
	const old = parseEnvFile(text).APP_KEY;
	if (!old || Buffer.from(old, 'base64').length !== 32)
		throw new Error(
			say(
				`${envFile} içinde geçerli bir APP_KEY yok; hiçbir şey değişmedi.`,
				`There is no valid APP_KEY in ${envFile}; nothing was changed.`
			)
		);

	const earlier = finishKeyChange(db, envFile);
	if (earlier.finished) return { changed: earlier.byNext, unreadable: [], finished: true };

	const key = randomBytes(32).toString('base64');
	const lines = text
		.split('\n')
		.map((l) => (/^\s*APP_KEY\s*=/.test(l) ? `APP_KEY=${key}` : l))
		.join('\n');
	if (parseEnvFile(lines).APP_KEY !== key)
		throw new Error(
			say('Yeni yapılandırma yazılamadı.', 'The new configuration could not be written.')
		);
	writeDurable(pending, lines, statSync(envFile));

	let done;
	try {
		done = resealAll(db, old, key);
	} catch (e) {
		rmSync(pending, { force: true });
		throw e;
	}
	db.pragma('wal_checkpoint(TRUNCATE)');
	hooks.beforeSwitch?.();
	renameDurable(pending, envFile);
	return { ...done, finished: false };
}
