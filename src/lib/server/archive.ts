// An opened backup as a source of records: the copy of the panel database inside it is brought to
// today's schema in a file of its own, and secrets written with another server's key are readable
// through that server's panel.env, which is in the same backup.
import { fake } from '#lib/server/fake.js';
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	renameSync,
	rmSync,
	statSync
} from 'node:fs';
import { join } from 'node:path';
import { userInfo } from 'node:os';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { agent } from '#lib/server/agent/client.js';
import { archiveInUse, useArchive } from '#lib/server/archive-use.js';
import { PANEL_COPY, type AgentLike, type BackupRunRow } from '#lib/server/backups.js';
import { config } from '#lib/server/config.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { createDb, MIGRATIONS_FOLDER, runMigrations, type Db } from '#lib/server/db/index.js';
import * as m from '#lib/paraglide/messages.js';
import { UNLIMITED_MS } from '#lib/shared/agent/protocol.js';

export type Archive = {
	run: BackupRunRow;
	/** The folder the backup was opened in; a file of the server is at `root + its path`. */
	root: string;
	db: Db;
	/** A secret of the backup, encrypted with this server's key. */
	secret(value: string): string;
	/** A secret of the backup in plain text. */
	reveal(value: string): string;
};

const VIEW_DIR = () => `${config.DATA_DIR}/restore-view`;
const viewFile = (id: number) => `${VIEW_DIR()}/${id}.db`;
export const archiveRoot = (run: Pick<BackupRunRow, 'log'>): string => run.log.split('\n')[0] ?? '';

/** Brings the copy to today's schema; a backup of a newer panel cannot be read by this one. */
export function upgradeCopy(db: Db, folder = MIGRATIONS_FOLDER): void {
	const newest = Math.max(
		...readMigrationFiles({ migrationsFolder: folder }).map((f) => f.folderMillis)
	);
	const { at } = db.$client
		.prepare('select max(created_at) as at from __drizzle_migrations')
		.get() as { at: number | null };
	if ((at ?? 0) > newest) throw new Error(m.restore_error_newer());
	runMigrations(db, folder);
}

async function copyDatabase(run: BackupRunRow, a: AgentLike): Promise<void> {
	// made under another name and put in place when it is whole and upgraded: the file's being there
	// is what says "ready", and a copy cut short (the panel stopped, the agent failed) was taken
	// for a whole one (review)
	const file = `${viewFile(run.id)}.part`;
	mkdirSync(VIEW_DIR(), { recursive: true, mode: 0o700 });
	forgetView(run.id);
	try {
		if (fake()) copyFileSync(PANEL_COPY(), file);
		else {
			const from = `${archiveRoot(run)}${PANEL_COPY()}`;
			await a.call('fs.transfer', { from, to: file, move: false }, { timeoutMs: UNLIMITED_MS });
			// the agent writes as root; the panel opens it
			await a.call('fs.chown', { path: file, user: userInfo().username, recursive: false });
		}
		chmodSync(file, 0o600);
		const db = createDb(file);
		try {
			upgradeCopy(db);
		} finally {
			db.$client.close();
		}
		renameSync(file, viewFile(run.id));
	} catch (e) {
		forgetView(run.id);
		throw e;
	}
}

/** How long a prepared copy is kept after it was made; opening the backup again makes a new one. */
export const VIEW_KEPT_MS = 7 * 86_400_000;

/**
 * Drops prepared copies older than a week and those cut short. Each is a whole panel database with
 * its secrets; nothing removed them while their backup stayed (review). One being made or read stays,
 * its journal files with it: a restore can run for longer than the night (review).
 */
export function sweepViews(now = Date.now()): number {
	if (!existsSync(VIEW_DIR())) return 0;
	let gone = 0;
	for (const f of readdirSync(VIEW_DIR())) {
		const id = Number(/^(\d+)\.db/.exec(f)?.[1]);
		if (archiveInUse(id)) continue;
		const path = join(VIEW_DIR(), f);
		const old = now - statSync(path).mtimeMs > VIEW_KEPT_MS;
		if (!old && /^\d+\.db$/.test(f)) continue;
		// beside a copy in use: its journal files, which SQLite removes itself
		if (!old && /^\d+\.db-(wal|shm)$/.test(f)) continue;
		rmSync(path, { force: true });
		gone++;
	}
	return gone;
}

async function keyOf(run: BackupRunRow, a: AgentLike): Promise<string> {
	if (fake()) return config.APP_KEY;
	const r = await a
		.call('fs.read', { path: `${archiveRoot(run)}/etc/atc-server/panel.env`, maxBytes: 65_536 })
		.catch(() => null);
	return /^APP_KEY=["']?([^"'\s]+)/m.exec(r?.content ?? '')?.[1] ?? config.APP_KEY;
}

const copying = new Map<number, Promise<void>>();
/** Opens the backup for `work`; the prepared copy is kept until the opened backup is deleted. */
export async function withArchive<T>(
	run: BackupRunRow,
	work: (archive: Archive) => Promise<T> | T,
	a: AgentLike = agent
): Promise<T> {
	const done = useArchive(run.id);
	try {
		if (copying.has(run.id) || !existsSync(viewFile(run.id))) {
			const ready = copying.get(run.id) ?? copyDatabase(run, a);
			copying.set(run.id, ready);
			await ready.finally(() => copying.delete(run.id));
		}
		const key = await keyOf(run, a);
		const db = createDb(viewFile(run.id));
		const reveal = (value: string) => decryptSecret(value, key);
		try {
			return await work({
				run,
				root: archiveRoot(run),
				db,
				reveal,
				secret: (value) => encryptSecret(reveal(value))
			});
		} finally {
			db.$client.close();
		}
	} finally {
		done();
	}
}

/** Drops the prepared copy of an opened backup. */
export function forgetView(id: number): void {
	if (!existsSync(VIEW_DIR())) return;
	for (const f of readdirSync(VIEW_DIR()))
		if (f.startsWith(`${id}.db`)) rmSync(join(VIEW_DIR(), f), { force: true });
}
