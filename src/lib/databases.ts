// Pure helpers for the database pages: the engine table, state tones and dialog states. Client-safe.
import type { Tone } from '#lib/components/app/tone.js';

export const ENGINE_IDS = ['postgres', 'mysql', 'mariadb', 'mongodb', 'redis', 'valkey'] as const;
export type Engine = (typeof ENGINE_IDS)[number];

/** Default images are pinned majors (never `latest`: a major jump refuses to start on the old data dir). */
export const ENGINES: Record<
	Engine,
	{
		label: string;
		image: string;
		port: number;
		dataPath: string;
		hasUsers: boolean;
		/** Its database can get another name while it is in use. */
		renamesDatabase: boolean;
		/** The smallest memory limit it can be given, in MiB: below it the engine does not start. */
		minMemoryMb: number;
		license: string;
	}
> = {
	postgres: {
		label: 'PostgreSQL',
		image: 'postgres:18',
		port: 5432,
		dataPath: '/var/lib/postgresql',
		hasUsers: true,
		renamesDatabase: true,
		minMemoryMb: 128,
		license: 'PostgreSQL'
	},
	mysql: {
		label: 'MySQL',
		image: 'mysql:9',
		port: 3306,
		dataPath: '/var/lib/mysql',
		hasUsers: true,
		renamesDatabase: false,
		minMemoryMb: 384,
		license: 'GPLv2'
	},
	mariadb: {
		label: 'MariaDB',
		image: 'mariadb:lts',
		port: 3306,
		dataPath: '/var/lib/mysql',
		hasUsers: true,
		renamesDatabase: false,
		minMemoryMb: 128,
		license: 'GPLv2'
	},
	mongodb: {
		label: 'MongoDB',
		// major and minor: a minor release reads the files of the one before it, not of any older one
		image: 'mongo:9.0',
		port: 27017,
		dataPath: '/data/db',
		hasUsers: true,
		renamesDatabase: false,
		minMemoryMb: 512,
		license: 'SSPLv1'
	},
	redis: {
		label: 'Redis',
		image: 'redis:8',
		port: 6379,
		dataPath: '/data',
		hasUsers: false,
		renamesDatabase: false,
		minMemoryMb: 128,
		license: 'AGPLv3 / RSALv2 / SSPLv1'
	},
	valkey: {
		label: 'Valkey',
		image: 'valkey/valkey:9',
		port: 6379,
		dataPath: '/data',
		hasUsers: false,
		renamesDatabase: false,
		minMemoryMb: 128,
		license: 'BSD-3'
	}
};

/**
 * Where the image of an engine keeps its data, from the image's own variables. PostgreSQL moved it
 * with version 18: a volume mounted one folder too high stays empty, and the data goes into an
 * unnamed volume that the next container does not get.
 */
export function dataPathOf(engine: Engine, imageEnv: readonly string[]): string {
	const { dataPath } = ENGINES[engine];
	// no other image has the variable
	const set = imageEnv.find((e) => e.startsWith('PGDATA='))?.slice('PGDATA='.length);
	return set === `${dataPath}/data` ? set : dataPath;
}
/** The PostgreSQL major of an image; null for other engines and images that do not say. */
export const pgMajorOf = (imageEnv: readonly string[]): string | null =>
	imageEnv.find((e) => e.startsWith('PG_MAJOR='))?.slice('PG_MAJOR='.length) ?? null;

export type DatabaseSummary = {
	id: string;
	name: string;
	engine: Engine;
	image: string;
	containerName: string;
	port: number | null;
	/** Docker state of the container; null when the container does not exist, undefined when Docker did not answer. */
	state: string | null | undefined;
	/** A newer image than the one it runs is on disk. */
	imageUpdate: boolean;
	/** Database and user names (engines with users); the detail page sends them for the settings form. */
	dbName?: string | null;
	dbUser?: string | null;
	/** Memory limit of the container in MiB; null: none. */
	memoryMb?: number | null;
	/** MongoDB: it runs as a replica set of one. */
	replicaSet?: boolean;
};

/** How many days back a database that keeps every change can go. */
export const REWIND_DAYS = { min: 1, max: 30, normal: 7 } as const;

/** The account a load into a MongoDB works with while it runs (`mongo-load.ts`). */
export const MONGO_LOADER = 'atc_load';

/**
 * Names the server keeps for itself: a MariaDB called "MySQL" got its own schema `mysql` as the
 * app's database, account tables included. PostgreSQL refuses `pg_…` as a role.
 */
const isReservedName = (engine: Engine, field: 'dbName' | 'dbUser', name: string): boolean =>
	RESERVED[engine](field, name);
/** MySQL takes 32 characters in the name of an account and no more; the others at least 63. */
const nameMax = (engine: Engine, field: 'dbName' | 'dbUser'): number =>
	engine === 'mysql' && field === 'dbUser' ? 32 : 63;
/** What every engine takes unquoted. */
export const NAME_FORM = /^[a-z][a-z0-9_]*$/;
/** Why a name cannot be used for a database or its account; null when it can. */
export function nameProblem(
	engine: Engine,
	field: 'dbName' | 'dbUser',
	name: string
): 'form' | 'long' | 'reserved' | null {
	if (!NAME_FORM.test(name)) return 'form';
	if (name.length > nameMax(engine, field)) return 'long';
	return isReservedName(engine, field, name) ? 'reserved' : null;
}
/** One name for a database and its account, out of its id: always one `nameProblem` lets through. */
export function nameFromId(engine: Engine, id: string): string {
	const name = id.replace(/-/g, '_');
	const own = (['dbName', 'dbUser'] as const).some((field) => isReservedName(engine, field, name));
	// in front: PostgreSQL refuses `pg_…` whatever comes behind it
	return (own || !/^[a-z]/.test(name) ? `db_${name}` : name).slice(0, nameMax(engine, 'dbUser'));
}
const RESERVED: Record<Engine, (field: 'dbName' | 'dbUser', name: string) => boolean> = {
	postgres: (field, name) =>
		name.startsWith('pg_') ||
		(field === 'dbName' ? ['template0', 'template1'] : ['public', 'none']).includes(name),
	mysql: (field, name) =>
		(field === 'dbName'
			? ['mysql', 'sys', 'information_schema', 'performance_schema']
			: ['root', 'public']
		).includes(name),
	mongodb: (field, name) =>
		(field === 'dbName' ? ['admin', 'local', 'config'] : [MONGO_LOADER]).includes(name),
	mariadb: (field, name) =>
		(field === 'dbName'
			? ['mysql', 'sys', 'information_schema', 'performance_schema']
			: ['root', 'healthcheck', 'public']
		).includes(name),
	// neither has databases or users with a name
	redis: () => false,
	valkey: () => false
};

/**
 * A memory limit to offer for one database on a server with this much memory: a quarter of it,
 * in steps of 256 MiB. Nothing is set from it; the field stays empty until somebody fills it.
 */
export const suggestedDbMemoryMb = (totalBytes: number): number =>
	Math.max(256, Math.round(totalBytes / 4 / 1024 ** 2 / 256) * 256);
/**
 * How much of its container's limit a key/value store keeps for its data: the rest is for the
 * copy it makes while saving and for its connections. At that mark it refuses new writes instead
 * of being ended by the system with what it held.
 */
export const kvMaxMemoryMb = (limitMb: number): number => Math.floor(limitMb * 0.75);

export type ActiveDatabase =
	| null
	| { kind: 'create' }
	| {
			kind: 'restart' | 'stop' | 'start' | 'upgrade' | 'version' | 'rebuild' | 'retry';
			database: DatabaseSummary;
	  }
	| { kind: 'delete'; database: DatabaseSummary };

/** File extensions a restorable upload may carry, per engine (lowercase, without the dot). */
export const UPLOAD_EXTENSIONS: Record<Engine, readonly string[]> = {
	postgres: ['dump', 'sql', 'sql.gz'],
	mysql: ['sql', 'sql.gz'],
	mariadb: ['sql', 'sql.gz'],
	mongodb: ['archive', 'archive.gz', 'gz'],
	redis: ['rdb'],
	valkey: ['rdb']
};

/** Repository of the engine's official image: a chosen version is only ever appended to it. */
export function engineRepo(engine: Engine): string {
	return ENGINES[engine].image.split(':')[0];
}
export function engineDefaultVersion(engine: Engine): string {
	return imageVersion(ENGINES[engine].image);
}
/** "PostgreSQL 17": the engine with the version its image runs. */
export function engineTitle(engine: Engine, image: string): string {
	return `${ENGINES[engine].label} ${imageVersion(image)}`;
}
/** A Docker image tag: what may follow the colon. */
export const IMAGE_TAG = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;

/** The image tag, shown as the version ("18" for postgres:18). */
export function imageVersion(image: string): string {
	const at = image.indexOf('@');
	const ref = at >= 0 ? image.slice(0, at) : image;
	const colon = ref.lastIndexOf(':');
	return colon > ref.lastIndexOf('/') ? ref.slice(colon + 1) : 'latest';
}

export type DbStateKey = 'running' | 'stopped' | 'missing' | 'unknown';
export function dbStateKey(state: string | null | undefined): DbStateKey {
	if (state === undefined) return 'unknown';
	if (state === null) return 'missing';
	return state === 'running' || state === 'restarting' ? 'running' : 'stopped';
}
const dbTones: Record<DbStateKey, Tone> = {
	running: 'ok',
	stopped: 'muted',
	missing: 'err',
	unknown: 'warn'
};
export const dbStateTone = (state: string | null | undefined): Tone => dbTones[dbStateKey(state)];

export const dumpTone = (status: string): Tone =>
	status === 'ok' ? 'ok' : status === 'failed' ? 'err' : 'info';

/** Password shown as bullets; the length of the real one is not revealed. */
export const MASK = '••••••••';
/** A connection URL with the password replaced by bullets. */
export const maskUrl = (url: string, password: string): string =>
	password ? url.split(encodeURIComponent(password)).join(MASK) : url;

export type ConnectionInfo = {
	dockerHost: string;
	dockerPort: number;
	hostPort: number | null;
	user: string | null;
	dbName: string | null;
	password: string;
	urlDocker: string;
	urlHost: string | null;
};

/** A database of another server that a copy can be kept of. */
export type OfferedDatabase = {
	id: string;
	name: string;
	engine: string;
	image: string;
	/** It writes the log a copy reads, and runs there. */
	ready: boolean;
};

/** A copy of a database of another server, as the list shows it. */
export type StandbyView = {
	id: string;
	name: string;
	server: string;
	image: string;
	state: 'copying' | 'following' | 'broken' | 'taking' | 'telling';
	/** Work on it is under way. */
	jobId: string | null;
	syncedAt: string | null;
	error: string | null;
	/** The third server; null: it takes no place by itself. */
	witness: string | null;
	guarded: boolean;
};
export const standbyTone = (s: Pick<StandbyView, 'state' | 'error'>): Tone =>
	s.state === 'broken' ? 'err' : s.state === 'following' ? (s.error ? 'warn' : 'ok') : 'info';
