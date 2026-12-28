// The backup repositories: any number of restic repositories on this server's disks, mounted remote
// disks, SFTP servers or S3 stores. Their specifications, passwords included, are encrypted at rest
// with APP_KEY and leave this module only for the agent; everything else sees `describeRepo`.
import { randomBytes } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { backupRepo as table, backupSet } from '#lib/server/db/schema.js';
import { log } from '#lib/server/log.js';
import type { Undeletable } from '#lib/backups.js';
import { DEFAULT_REPO_PATH, resticRepo, type ResticRepo } from '#lib/shared/agent/ops.js';

export type BackupRepo = {
	id: string;
	/** Shown everywhere; never empty. */
	name: string;
	/** Part of the scheduled backups and checks. */
	scheduled: boolean;
	createdAt: string;
	spec: ResticRepo;
};

const lastPart = (path: string): string => path.split('/').filter(Boolean).at(-1) ?? path;

/** What a repository is called until it gets a name: its disk, server or bucket. */
export function defaultName(spec: ResticRepo): string {
	switch (spec.kind) {
		case 'local':
			return lastPart(spec.mount ?? spec.path);
		case 'sftp':
			return spec.host;
		case 's3':
			return spec.bucket;
		case 'rest':
			return new URL(spec.url).hostname;
	}
}

function parse(row: typeof table.$inferSelect): BackupRepo[] {
	try {
		const spec = resticRepo.parse(JSON.parse(decryptSecret(row.configEnc)));
		return [
			{
				id: row.id,
				name: row.name || defaultName(spec),
				scheduled: row.scheduled,
				createdAt: row.createdAt,
				spec
			}
		];
	} catch (e) {
		log.error({ err: e, id: row.id }, 'backup repository setting unreadable');
		return [];
	}
}

/** The server's own repository first, then in the order they were connected. */
export const listRepos = (db: Db = getDb()): BackupRepo[] =>
	db
		.select()
		.from(table)
		.orderBy(sql`rowid`)
		.all()
		.flatMap(parse)
		.sort((a, b) => Number(isDefaultRepo(b.spec)) - Number(isDefaultRepo(a.spec)));

export function getRepo(id: string, db: Db = getDb()): BackupRepo | null {
	const row = db.select().from(table).where(eq(table.id, id)).get();
	return row ? (parse(row)[0] ?? null) : null;
}

export const hasRepo = (db: Db = getDb()): boolean => listRepos(db).length > 0;

/** The server's own repository: always there, never disconnected. */
export const isDefaultRepo = (spec: ResticRepo): boolean =>
	spec.kind === 'local' && spec.path === DEFAULT_REPO_PATH;

/** `wanted`, or with a number behind it while another repository has that name. */
export function freeName(wanted: string, taken: readonly string[]): string {
	let name = wanted;
	for (let n = 2; taken.includes(name); n++) name = `${wanted} ${n}`;
	return name;
}

export function addRepo(spec: ResticRepo, name = '', db: Db = getDb()): BackupRepo {
	const now = new Date().toISOString();
	const id = randomBytes(4).toString('hex');
	db.insert(table)
		.values({
			id,
			name: freeName(
				name || defaultName(spec),
				listRepos(db).map((r) => r.name)
			),
			configEnc: encryptSecret(JSON.stringify(resticRepo.parse(spec))),
			createdAt: now,
			updatedAt: now
		})
		.run();
	return getRepo(id, db)!;
}

export function updateRepo(
	id: string,
	patch: { name?: string; scheduled?: boolean; spec?: ResticRepo },
	db: Db = getDb()
): void {
	const { spec, ...rest } = patch;
	db.update(table)
		.set({
			...rest,
			...(spec && { configEnc: encryptSecret(JSON.stringify(resticRepo.parse(spec))) }),
			updatedAt: new Date().toISOString()
		})
		.where(eq(table.id, id))
		.run();
}

/** The connection goes, with what the panel wrote down of the backups in it. */
export const deleteRepo = (id: string, db: Db = getDb()): void =>
	db.transaction((tx) => {
		tx.delete(backupSet).where(eq(backupSet.repoId, id)).run();
		tx.delete(table).where(eq(table.id, id)).run();
	});

/** Where the repository is, without secrets. */
export function describeRepo(spec: ResticRepo): { kind: ResticRepo['kind']; target: string } {
	switch (spec.kind) {
		case 'local':
			return { kind: 'local', target: spec.path };
		case 'sftp':
			return {
				kind: 'sftp',
				target: `${spec.user}@${spec.host}:${spec.port}${spec.path.startsWith('/') ? '' : '/~/'}${spec.path}`
			};
		case 's3':
			return {
				kind: 's3',
				target: `${spec.endpoint}/${spec.bucket}${spec.prefix ? `/${spec.prefix}` : ''}`
			};
		case 'rest':
			return { kind: 'rest', target: spec.url };
	}
}

/** Whether what is in it can be deleted from this server. */
export const undeletable = (spec: ResticRepo): Undeletable =>
	spec.kind === 'rest' ? spec.undeletable : 'no';
/**
 * The other side lets old backups go; nothing is deleted from here. One that stopped refusing counts
 * all the same: that it can be deleted now is a reason to look, not to begin.
 */
export const keepsItself = (repo: Pick<BackupRepo, 'spec'>): boolean =>
	undeletable(repo.spec) !== 'no';

/** The repositories that are kept on the disk mounted at `mount`. */
export const reposOnDisk = (mount: string, db: Db = getDb()): BackupRepo[] =>
	listRepos(db).filter(
		({ spec }) =>
			spec.kind === 'local' && (spec.path === mount || spec.path.startsWith(`${mount}/`))
	);

/** Folders of local repositories as restic exclude patterns: a backup must not contain itself. */
export const repoExcludes = (repos: readonly BackupRepo[]): string[] =>
	repos.flatMap(({ spec }) =>
		spec.kind === 'local' ? [spec.path.replace(/[\\*?[\]]/g, '\\$&')] : []
	);
