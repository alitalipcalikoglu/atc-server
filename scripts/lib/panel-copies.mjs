// The copies of the panel's database a server already has, for the day `panel.db` does not open any
// more: the archives of `npm run backup`, the copies taken before updates, the one every backup run
// leaves in the data folder, and the snapshots in a backup repository.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync
} from 'node:fs';
import { join } from 'node:path';
import { parseEnvFile } from './env.mjs';
import { secretsOpened } from './rekey-core.mjs';
import { say } from './lang.mjs';

export const DEFAULT_REPO = '/var/backups/atc-restic';
const RESTIC_BIN = process.env.RESTIC_BIN ?? '/opt/atc-server/bin/restic';

/** Files on this server that hold the panel's database, newest first. */
export function localCopies({ backupDir, dataDir }) {
	const files = existsSync(backupDir)
		? readdirSync(backupDir)
				.filter((f) => /^atc-\d+T\d+\.tar\.gz$|^pre-update-.*\.db$/.test(f))
				.map((f) => join(backupDir, f))
		: [];
	const nightly = join(dataDir, 'backup', 'panel.db');
	if (existsSync(nightly)) files.push(nightly);
	return files
		.map((path) => ({ path, at: statSync(path).mtime.toISOString() }))
		.sort((a, b) => (a.at < b.at ? 1 : -1));
}

/** What a copy written by a newer release than this one is called. */
export const NEWER_RELEASE = say(
	'daha yeni bir sürümün veritabanı',
	'the database of a newer release'
);

/**
 * The time of the newest change to the schema this release knows (drizzle/meta/_journal.json of
 * `root`, the folder of the release); null when it cannot be read.
 */
export function newestMigration(root) {
	try {
		const journal = JSON.parse(readFileSync(join(root, 'drizzle/meta/_journal.json'), 'utf8'));
		const times = journal.entries.map((e) => Number(e.when)).filter(Number.isFinite);
		return times.length > 0 ? Math.max(...times) : null;
	} catch {
		return null;
	}
}

/**
 * The names of the stored settings the running panel could not read (it notes them at its start,
 * src/lib/server/settings.ts). Empty when there are none or the note itself cannot be read.
 */
export function unreadableSettingsOf(Database, file) {
	let db;
	try {
		db = new Database(file, { readonly: true, fileMustExist: true });
		const text = db
			.prepare("select value from setting where key = 'settings_unreadable'")
			.pluck()
			.get();
		const keys = text ? JSON.parse(text).keys : [];
		return Array.isArray(keys) ? keys.filter((k) => typeof k === 'string') : [];
	} catch {
		return [];
	} finally {
		db?.close();
	}
}

/**
 * Null when the file is a whole database of the panel, else what is wrong with it. With `newest`
 * (newestMigration) also when its schema is one this release does not know: after an update that
 * changed the schema was rolled back, the newest copies on the server are of the newer schema, and
 * one of them under the older release would not start.
 */
export function problemOf(Database, file, newest = null) {
	let db;
	try {
		db = new Database(file, { readonly: true, fileMustExist: true });
		const check = db.pragma('integrity_check(5)').map((r) => r.integrity_check);
		if (check.length !== 1 || check[0] !== 'ok') return check.join('; ');
		const own = db
			.prepare(
				"select count(*) from sqlite_master where type = 'table' and name in ('user', 'setting')"
			)
			.pluck()
			.get();
		if (own !== 2) return 'not a panel database';
		if (newest === null) return null;
		const tracked = db
			.prepare("select count(*) from sqlite_master where name = '__drizzle_migrations'")
			.pluck()
			.get();
		if (!tracked) return null;
		const at = db.prepare('select max(created_at) from __drizzle_migrations').pluck().get();
		return Number(at ?? 0) > newest ? NEWER_RELEASE : null;
	} catch (e) {
		return e instanceof Error ? e.message : String(e);
	} finally {
		db?.close();
	}
}

/** How many archives stay: 14 unless said; null for what is no whole number of 1 or more. */
export const keepOf = (value) =>
	value === undefined ? 14 : /^[1-9]\d{0,5}$/.test(value.trim()) ? Number(value) : null;

/** Puts a copy into `work` the way a restore reads it: `panel.db`, and `etc/` when it has one. */
export function unpackCopy(path, work) {
	mkdirSync(work, { recursive: true, mode: 0o700 });
	if (path.endsWith('.db')) copyFileSync(path, join(work, 'panel.db'));
	else execFileSync('tar', ['-xzf', path, '-C', work]);
	if (!existsSync(join(work, 'panel.db')))
		throw new Error(say('arşivde panel.db yok', 'no panel.db in the archive'));
}

function restic(repo, args, password) {
	return execFileSync(
		RESTIC_BIN,
		['-r', repo, ...(password ? [] : ['--insecure-no-password']), ...args],
		{
			encoding: 'utf8',
			maxBuffer: 64 * 1024 * 1024,
			// the password goes through the environment: an argument could be read by others
			env: { ...process.env, RESTIC_PASSWORD: password || undefined },
			stdio: ['ignore', 'pipe', 'inherit']
		}
	);
}

const SERVER_TAG = 'server:';
/** The snapshots of a repository that hold the panel's records, newest first. */
export function repoSnapshots(repo, password = '') {
	return JSON.parse(
		restic(repo, ['snapshots', '--json', '--no-lock', '--tag', 'files'], password) || '[]'
	)
		.map((s) => ({
			id: s.short_id ?? s.id.slice(0, 8),
			at: s.time,
			host: s.hostname,
			// the identity of the server that made it; none before 1.69.0
			server: s.tags?.find((t) => t.startsWith(SERVER_TAG))?.slice(SERVER_TAG.length) ?? null
		}))
		.sort((a, b) => (a.at < b.at ? 1 : -1));
}

/**
 * The identities of this server as the panel in place knows them (src/lib/server/backup/backup-owner.ts);
 * none when its database is gone, cannot be read, or came here from another machine.
 */
export function ownServers(Database, file, machineId = readMachineId()) {
	let db;
	try {
		db = new Database(file, { readonly: true, fileMustExist: true });
		const text = db
			.prepare("select value from setting where key = 'server_identity'")
			.pluck()
			.get();
		const me = JSON.parse(text);
		const here = createHash('sha256').update(`atc-server:${machineId}`).digest('hex').slice(0, 16);
		return me.machine === here ? [me.id, ...me.former] : [];
	} catch {
		return [];
	} finally {
		db?.close();
	}
}
function readMachineId() {
	try {
		return readFileSync('/etc/machine-id', 'utf8').trim();
	} catch {
		return '';
	}
}

/**
 * The snapshot to restore: the one named, else the newest of this server. Servers may share a
 * repository, and even a name: the newest of all gave one the records and the key of another. What
 * this server is known by (`servers`) says it for sure; without that the name does, as long as one
 * server alone carries it. With none of its own (a new server) the newest is taken only when all
 * are of one server.
 */
export function pickSnapshot(all, { id, host, servers = [] }) {
	if (id) return all.find((s) => s.id === id.slice(0, 8)) ?? null;
	const own = all.find((s) => s.server && servers.includes(s.server));
	if (own) return own;
	const named = all.filter((s) => s.host === host);
	const among = named.length ? named : all;
	const newestOf = new Map();
	for (const s of among) {
		const who = named.length ? (s.server ?? '') : `${s.host} ${s.server ?? ''}`;
		if (!newestOf.has(who)) newestOf.set(who, s);
	}
	// those without an identity are from before there was one: of the server that has one now
	const others = [...newestOf.values()].filter(
		(s) => s.server || ![...newestOf.values()].some((o) => o.server && o.host === s.host)
	);
	if (others.length > 1)
		throw new Error(
			`${say(
				`depoda birden çok sunucunun yedeği var ve hangisinin bu sunucunun (${host}) olduğu bilinmiyor. Birini --snapshot ile seçin:`,
				`the repository has backups of several servers, and which of them is this one (${host}) is not known. Pick one with --snapshot:`
			)}\n${others
				.map(
					(s) =>
						`  ${s.host}${s.server ? ` (${s.server.slice(0, 8)})` : ''}: --snapshot ${s.id} (${s.at.slice(0, 16)})`
				)
				.join('\n')}`
		);
	return among[0] ?? null;
}

/** Takes the panel's database and configuration out of one snapshot into `work`. */
export function unpackSnapshot(repo, id, work, { dataDir, confDir, password = '' }) {
	const out = join(work, 'snapshot');
	const db = join(dataDir, 'backup', 'panel.db');
	restic(
		repo,
		['restore', id, '--no-lock', '--target', out, '--include', db, '--include', confDir],
		password
	);
	if (!existsSync(join(out, db)))
		throw new Error(say(`${id}: yedekte panel.db yok`, `${id}: no panel.db in the backup`));
	copyFileSync(join(out, db), join(work, 'panel.db'));
	if (existsSync(join(out, confDir)))
		cpSync(join(out, confDir), join(work, 'etc'), { recursive: true });
}

/** What a copy whose secrets the key does not open is called. */
export const OTHER_KEY = say(
	'gizli değerleri eldeki anahtarla açılmıyor',
	'the key at hand does not open its secrets'
);

/**
 * Null when the secrets of an unpacked copy can be read after it is restored: with the key the copy
 * brings (its `etc/`), or, for a copy of the database alone, with the key in place. A copy from
 * before a change of the key, or one that outlived the loss of the key, passed every other check
 * and came back as a healthy panel that could open nothing.
 */
export function keyProblemOf(Database, work, confDir) {
	const key = existsSync(join(work, 'etc')) ? keyOf(join(work, 'etc')) : keyOf(confDir);
	let db;
	try {
		db = new Database(join(work, 'panel.db'), { readonly: true, fileMustExist: true });
		const { total, opened } = secretsOpened(db, key);
		return total > 0 && opened === 0 ? OTHER_KEY : null;
	} catch (e) {
		return e instanceof Error ? e.message : String(e);
	} finally {
		db?.close();
	}
}

const keyOf = (dir) => {
	const file = join(dir, 'panel.env');
	return existsSync(file) ? (parseEnvFile(readFileSync(file, 'utf8')).APP_KEY ?? null) : null;
};
/**
 * Whether the configuration of a copy is needed: the one in place opens the copy's secrets when
 * both have the same key, and it may be newer (a domain changed since).
 */
export const needsConfig = (work, confDir) =>
	existsSync(join(work, 'etc')) && keyOf(confDir) !== keyOf(join(work, 'etc'));
