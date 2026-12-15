// Pure helpers for the database pages: the engine table, state tones and dialog states. Client-safe.
import type { Tone } from '#lib/components/app/tone.js';

export type Engine = 'postgres' | 'mariadb' | 'redis' | 'valkey';
export const ENGINE_IDS: readonly Engine[] = ['postgres', 'mariadb', 'redis', 'valkey'];

/** Pinned majors (never `latest`: a major jump refuses to start on the old data dir). */
export const ENGINES: Record<
	Engine,
	{
		label: string;
		image: string;
		port: number;
		dataPath: string;
		hasUsers: boolean;
		license: string;
	}
> = {
	postgres: {
		label: 'PostgreSQL 18',
		image: 'postgres:18',
		port: 5432,
		dataPath: '/var/lib/postgresql',
		hasUsers: true,
		license: 'PostgreSQL'
	},
	mariadb: {
		label: 'MariaDB LTS',
		image: 'mariadb:lts',
		port: 3306,
		dataPath: '/var/lib/mysql',
		hasUsers: true,
		license: 'GPLv2'
	},
	redis: {
		label: 'Redis 8',
		image: 'redis:8',
		port: 6379,
		dataPath: '/data',
		hasUsers: false,
		license: 'AGPLv3 / RSALv2 / SSPLv1'
	},
	valkey: {
		label: 'Valkey 9',
		image: 'valkey/valkey:9',
		port: 6379,
		dataPath: '/data',
		hasUsers: false,
		license: 'BSD-3'
	}
};

export type DatabaseSummary = {
	id: string;
	name: string;
	engine: Engine;
	image: string;
	containerName: string;
	port: number | null;
	/** Docker state of the container; null when the container does not exist. */
	state: string | null;
	/** Database and user names (engines with users); the detail page sends them for the settings form. */
	dbName?: string | null;
	dbUser?: string | null;
};

export type ActiveDatabase =
	| null
	| { kind: 'create' }
	| { kind: 'restart' | 'stop' | 'start'; database: DatabaseSummary }
	| { kind: 'delete'; database: DatabaseSummary };

/** File extensions a restorable upload may carry, per engine (lowercase, without the dot). */
export const UPLOAD_EXTENSIONS: Record<Engine, readonly string[]> = {
	postgres: ['dump', 'sql', 'sql.gz'],
	mariadb: ['sql', 'sql.gz'],
	redis: ['rdb'],
	valkey: ['rdb']
};

/** Restoring through `docker exec` works for engines with a SQL/dump client; key-value stores do not. */
export const canRestore = (engine: Engine): boolean =>
	engine === 'postgres' || engine === 'mariadb';

/** The image tag, shown as the version ("18" for postgres:18). */
export function imageVersion(image: string): string {
	const at = image.indexOf('@');
	const ref = at >= 0 ? image.slice(0, at) : image;
	const colon = ref.lastIndexOf(':');
	return colon > ref.lastIndexOf('/') ? ref.slice(colon + 1) : 'latest';
}

export type DbStateKey = 'running' | 'stopped' | 'missing';
export function dbStateKey(state: string | null): DbStateKey {
	if (state === null) return 'missing';
	return state === 'running' || state === 'restarting' ? 'running' : 'stopped';
}
const dbTones: Record<DbStateKey, Tone> = { running: 'ok', stopped: 'muted', missing: 'err' };
export const dbStateTone = (state: string | null): Tone => dbTones[dbStateKey(state)];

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
