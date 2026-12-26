// Pure helpers for the database pages: the engine table, state tones and dialog states. Client-safe.
import type { Tone } from '#lib/components/app/tone.js';

export type Engine = 'postgres' | 'mariadb' | 'redis' | 'valkey';
export const ENGINE_IDS: readonly Engine[] = ['postgres', 'mariadb', 'redis', 'valkey'];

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
		license: 'PostgreSQL'
	},
	mariadb: {
		label: 'MariaDB',
		image: 'mariadb:lts',
		port: 3306,
		dataPath: '/var/lib/mysql',
		hasUsers: true,
		renamesDatabase: false,
		license: 'GPLv2'
	},
	redis: {
		label: 'Redis',
		image: 'redis:8',
		port: 6379,
		dataPath: '/data',
		hasUsers: false,
		renamesDatabase: false,
		license: 'AGPLv3 / RSALv2 / SSPLv1'
	},
	valkey: {
		label: 'Valkey',
		image: 'valkey/valkey:9',
		port: 6379,
		dataPath: '/data',
		hasUsers: false,
		renamesDatabase: false,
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
};

/**
 * Names the server keeps for itself: a MariaDB called "MySQL" got its own schema `mysql` as the
 * app's database, account tables included. PostgreSQL refuses `pg_…` as a role.
 */
export const isReservedName = (engine: Engine, field: 'dbName' | 'dbUser', name: string): boolean =>
	RESERVED[engine](field, name);
const RESERVED: Record<Engine, (field: 'dbName' | 'dbUser', name: string) => boolean> = {
	postgres: (field, name) =>
		name.startsWith('pg_') ||
		(field === 'dbName' ? ['template0', 'template1'] : ['public', 'none']).includes(name),
	mariadb: (field, name) =>
		(field === 'dbName'
			? ['mysql', 'sys', 'information_schema', 'performance_schema']
			: ['root', 'healthcheck', 'public']
		).includes(name),
	// neither has databases or users with a name
	redis: () => false,
	valkey: () => false
};

/** The smallest memory limit a database can be given, in MiB: below it the engines do not start. */
export const DB_MEMORY_MIN_MB = 128;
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
	mariadb: ['sql', 'sql.gz'],
	redis: ['rdb'],
	valkey: ['rdb']
};

/** The image tag, shown as the version ("18" for postgres:18). */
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
