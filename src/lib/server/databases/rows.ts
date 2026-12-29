// Panel-managed databases: one container per instance on the `atc` bridge network, data in a named
// volume, credentials generated here and kept encrypted. Host (pm2) apps reach an instance through a
// loopback port; docker apps by container name. Research and image notes: docs/research/docker.md.
// This file: their records, names, ports and secrets.
import { engineOf } from '#lib/server/databases/engines/index.js';
import { randomBytes } from 'node:crypto';
import { engineRepo, ENGINE_IDS, ENGINES, IMAGE_TAG, isReservedName } from '#lib/databases.js';
import { slugify } from '#lib/server/platform/slug.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import type { DatabaseRow, Engine } from '#lib/server/databases/types.js';
import { type Db, type DbOrTx, getDb } from '#lib/server/db/index.js';
import { database } from '#lib/server/db/schema.js';
import { fake } from '#lib/server/fake.js';
import { portListening } from '#lib/server/host/host-ports.js';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

export const DB_PORT_RANGE = { min: 5000, max: 5999 } as const;

/** The name of a database or of its account: what every engine takes unquoted. */
export const dbIdent = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/, 'identifier');
/** What `databaseInput` says of a name the server keeps for itself. */
export const RESERVED_NAME = 'reserved';
export const databaseInput = z
	.object({
		name: z.string().trim().min(1).max(80),
		engine: z.enum(ENGINE_IDS),
		dbName: dbIdent.optional().or(z.literal('').transform(() => undefined)),
		dbUser: dbIdent.optional().or(z.literal('').transform(() => undefined)),
		/** Image version tag of the engine's official repository; empty = the pinned default. */
		version: z
			.string()
			.trim()
			.regex(IMAGE_TAG)
			.optional()
			.or(z.literal('').transform(() => undefined)),
		/** Publish a loopback port for host apps. */
		expose: z.boolean().default(true)
	})
	.superRefine((v, ctx) => {
		for (const key of ['dbName', 'dbUser'] as const)
			if (v[key] !== undefined && isReservedName(v.engine, key, v[key]))
				ctx.addIssue({ code: 'custom', path: [key], message: RESERVED_NAME });
	});
export type DatabaseInput = z.infer<typeof databaseInput>;

export class DatabaseError extends Error {
	constructor(
		public readonly field: string,
		message: string
	) {
		super(message);
	}
}

export function generatePassword(bytes = 24): string {
	return randomBytes(bytes).toString('base64url');
}

export const containerNameFor = (id: string) => `atc-db-${id}`;
export const volumeFor = (id: string) => `atc-db-${id}-data`;

export function allocateDbPort(
	used: number[],
	range: { min: number; max: number } = DB_PORT_RANGE
): number {
	const taken = new Set(used);
	for (let p = range.min; p <= range.max; p++) if (!taken.has(p)) return p;
	throw new DatabaseError('port', 'no free port');
}

/**
 * Ports of the database range that something else on the server listens on, as far as the first free
 * one: what a new database skips. The port came from the panel's own records alone, so with 5000
 * taken by another program the first database could never be made.
 */
export async function busyDbPorts(
	taken: readonly number[],
	listening: (port: number) => Promise<boolean> = fake()
		? (port) => import('#lib/server/docker/docker-fake.js').then((f) => f.fakePortTaken(port))
		: portListening
): Promise<number[]> {
	const busy: number[] = [];
	for (;;) {
		let port: number;
		try {
			port = allocateDbPort([...taken, ...busy]);
		} catch {
			return busy;
		}
		if (!(await listening(port))) return busy;
		busy.push(port);
	}
}
export const recordedPorts = (db: Db = getDb()): number[] =>
	listDatabases(db)
		.map((r) => r.port)
		.filter((p): p is number => p !== null);

export function listDatabases(db: DbOrTx = getDb()): DatabaseRow[] {
	return db.select().from(database).orderBy(database.name).all();
}
/** `{id, name}` of every managed database, for pickers and labels. */
export function listDatabaseNames(db: Db = getDb()): { id: string; name: string }[] {
	return db
		.select({ id: database.id, name: database.name })
		.from(database)
		.orderBy(database.name)
		.all();
}
export function getDatabase(id: string, db: Db = getDb()): DatabaseRow | undefined {
	return db.select().from(database).where(eq(database.id, id)).get();
}
export function secretsOf(row: Pick<DatabaseRow, 'passwordEnc' | 'rootPasswordEnc'>) {
	return {
		password: decryptSecret(row.passwordEnc),
		rootPassword: row.rootPasswordEnc ? decryptSecret(row.rootPasswordEnc) : null
	};
}

/** The name derived from the label, with an ending when the server keeps it for itself. */
const freeName = (engine: Engine, name: string): string =>
	isReservedName(engine, 'dbName', name) || isReservedName(engine, 'dbUser', name)
		? `${name}_db`
		: name;

export function createDatabase(
	input: DatabaseInput,
	db: DbOrTx = getDb(),
	/** Ports something else on the server listens on (`busyDbPorts`). */
	busy: readonly number[] = []
): DatabaseRow {
	const base = slugify(input.name) || 'db';
	const existing = new Set(listDatabases(db).map((r) => r.id));
	let id = base;
	for (let n = 2; existing.has(id); n++) id = `${base}-${n}`;
	const engine = ENGINES[input.engine];
	const now = new Date().toISOString();
	const rows = listDatabases(db);
	const port = input.expose
		? allocateDbPort([...rows.map((r) => r.port).filter((p): p is number => p !== null), ...busy])
		: null;
	const inner = freeName(input.engine, id.replace(/-/g, '_'));
	const password = generatePassword();
	const rootPassword = engineOf(input).rootAccount ? generatePassword() : null;
	const row: DatabaseRow = {
		id,
		name: input.name,
		engine: input.engine,
		image: input.version ? `${engineRepo(input.engine)}:${input.version}` : engine.image,
		containerName: containerNameFor(id),
		volume: volumeFor(id),
		port,
		dbName: engine.hasUsers ? (input.dbName ?? inner) : null,
		dbUser: engine.hasUsers ? (input.dbUser ?? inner) : null,
		passwordEnc: encryptSecret(password),
		rootPasswordEnc: rootPassword ? encryptSecret(rootPassword) : null,
		pending: null,
		memoryMb: null,
		replicaSet: input.engine === 'mongodb',
		made: false,
		createdAt: now,
		updatedAt: now
	};
	db.insert(database).values(row).run();
	return row;
}

export function deleteDatabaseRow(id: string, db: Db = getDb()): void {
	db.delete(database).where(eq(database.id, id)).run();
}

/** Only the label changed: no container work, written at once. */
export function renameDatabase(row: DatabaseRow, name: string, db: Db = getDb()): void {
	db.update(database)
		.set({ name, updatedAt: new Date().toISOString() })
		.where(eq(database.id, row.id))
		.run();
}
