// What of Docker goes into a backup: the volumes of the panel's stacks and of the containers created
// in the panel. Whatever was set up by hand next to the panel is not touched. Files of a running
// database cannot be copied as they are, so a database the panel recognises is dumped instead.
import { z } from 'zod';
import { log } from '#lib/server/log.js';
import { ALTER_AWK, COLLATIONS } from '#lib/server/databases/db-load.js';
import { COMPOSE_LABEL, containerForm, SERVICE_LABEL } from '#lib/docker.js';
import type { ContainerCreateInput } from '#lib/server/docker/docker.js';
import { pinDoubts, pinsOf, type ImagePins } from '#lib/server/docker/image-pins.js';
import type { DockerContainer, OpResult } from '#lib/shared/agent/ops.js';

type DockerVolume = OpResult<'docker.volumes'>['volumes'][number];

/** A database that is asked for a dump; its password is read inside its own container. */
export type DockerDatabase = {
	/** Compose service, or the container's own name. */
	service: string;
	containerName: string;
	engine: DockerEngine;
	/** Volumes that hold nothing but what the dump holds. */
	volumes: string[];
	/** The same for folders of the server mounted into it. Missing in older backups. */
	folders?: string[];
};
export type DockerSource = {
	kind: 'stack' | 'container';
	name: string;
	/**
	 * `external`: not made by the compose file, so a restore has to make it. `outside`: its data is
	 * mounted from elsewhere by driver options, and only while one of its containers runs.
	 */
	volumes: { name: string; path: string; external?: boolean; outside?: boolean }[];
	/** Running services with a database that is copied as files, not dumped: may not be consistent. */
	live?: string[];
	databases: DockerDatabase[];
	/** How to create a single container again; a stack has its compose file. */
	spec?: ContainerCreateInput;
	/**
	 * The images it ran when it was backed up, by digest: service (a container: its name) →
	 * `repo@sha256:…`. A restore creates it with these, not with whatever its tags point to now.
	 */
	images?: ImagePins;
	/** Services whose containers ran different images: a restore starts them with one. */
	mixedImages?: string[];
	/** Volumes and folders not looked through to the end: a database there would be copied as files. */
	unseen?: string[];
	/** Of an app built here: what its image is (`docker.image.config`), which no registry can tell. */
	built?: string;
};
export type DockerEngine = 'postgres' | 'mysql';

const dockerSource = z.looseObject({
	kind: z.enum(['stack', 'container']),
	name: z.string().min(1),
	volumes: z.array(
		z.looseObject({
			name: z.string(),
			path: z.string(),
			external: z.boolean().optional(),
			/**
			 * Its data is mounted from elsewhere by driver options (NFS, CIFS, a bind, a disk), and
			 * only while a container that uses it runs: a backup mounts it for the copy, a restore
			 * does not put it back in place.
			 */
			outside: z.boolean().optional()
		})
	),
	live: z.array(z.string()).optional(),
	databases: z.array(
		z.looseObject({
			service: z.string(),
			containerName: z.string(),
			engine: z.enum(['postgres', 'mysql']),
			volumes: z.array(z.string()),
			folders: z.array(z.string()).optional()
		})
	),
	spec: z.looseObject({}).optional(),
	images: z.record(z.string(), z.string()).optional(),
	mixedImages: z.array(z.string()).optional(),
	unseen: z.array(z.string()).optional(),
	built: z.string().optional()
});

/**
 * The kept list of sources, also out of a backup of another version. An entry that does not read is
 * left out and counted: one of them must not hide the others, and the page says that it is missing.
 */
export function parseDockerSources(text: string): {
	sources: DockerSource[];
	unreadable: number;
} {
	const list = z.array(z.unknown()).parse(JSON.parse(text));
	const sources = list.flatMap((entry) => {
		const r = dockerSource.safeParse(entry);
		if (r.success) return [r.data as unknown as DockerSource];
		log.warn({ problems: r.error.issues.length }, 'docker source of a backup unreadable, left out');
		return [];
	});
	return { sources, unreadable: list.length - sources.length };
}

/** The last part of an image's name, without tag and digest. */
const imageName = (image: string): string =>
	(image.split('@')[0] ?? '').split('/').at(-1)?.replace(/:.*$/, '') ?? '';

/**
 * The engine by what the image is called: the official images, their variants and those of others
 * that keep the name in theirs (`bitnami/postgresql`, `tensorchord/pgvecto-rs`). An image with a
 * name of its own is known by the files of its data (`kinds` of dockerSources).
 */
export function engineOf(image: string): DockerEngine | null {
	const name = imageName(image);
	if (LIVE_ONLY.test(name)) return null;
	if (/^(postgres(ql)?|postgis|pgvecto(r|-rs)|timescaledb)([-_].*)?$/.test(name)) return 'postgres';
	if (/^(mysql|mariadb|percona(-server)?)([-_].*)?$/.test(name)) return 'mysql';
	return null;
}
/** What the files of a folder tell of (the agent's `docker.dataKinds`). */
export type DataKind = OpResult<'docker.dataKinds'>['kinds'][number]['kind'];
/** Databases without a dump of their own here: their live files are copied. */
const LIVE_ONLY =
	/^(mongo|mongodb(-.*)?|percona-server-mongodb|elasticsearch|opensearch|influxdb|clickhouse(-server)?|couchdb|cassandra|neo4j|cockroach|etcd|mssql-server|rethinkdb|arangodb|surrealdb|questdb)$/;
const DATA_DIRS: Record<DockerEngine, RegExp> = {
	postgres: /^\/var\/lib\/postgresql(\/|$)/,
	mysql: /^\/var\/lib\/mysql(\/|$)/
};

/** Sets `user`, MYSQL_PWD and `what` (what that user may dump). */
const MYSQL_LOGIN = [
	// a variable, or the file its *_FILE twin names; the MariaDB name first, then the MySQL one
	'val() { for n in "MARIADB_$1" "MYSQL_$1"; do',
	'eval "v=\\${$n:-}; f=\\${${n}_FILE:-}"',
	'[ -z "$v" ] && [ -n "$f" ] && v="$(cat "$f")"',
	'[ -n "$v" ] && { printf %s "$v"; return; }',
	'done; return 0; }',
	'user=root; what=--all-databases; MYSQL_PWD="$(val ROOT_PASSWORD)"',
	// a random root password is known to nobody: the application's own user dumps its own database
	'if [ -z "$MYSQL_PWD$(val ALLOW_EMPTY_ROOT_PASSWORD)$(val ALLOW_EMPTY_PASSWORD)" ] && [ -n "$(val USER)" ]; then',
	'user="$(val USER)"; what="--databases $(val DATABASE)"; MYSQL_PWD="$(val PASSWORD)"; fi',
	'export MYSQL_PWD'
];
/**
 * Prints the schemas in the data folder that a dump made with another login than root leaves out:
 * `schema:<folder>` for each that holds something, `own:<name>` for the one that is dumped, and
 * `done` at the end. With root there is nothing to say: everything is dumped.
 */
export const OTHER_SCHEMAS_SCRIPT = [
	...MYSQL_LOGIN,
	'[ "$user" = root ] && { echo done; exit 0; }',
	'dir=; for d in ${MYSQL_DATA_DIRS:-/var/lib/mysql /bitnami/mariadb/data /bitnami/mysql/data}; do',
	'[ -z "$dir" ] && [ -d "$d/mysql" ] && dir="$d"; done',
	'[ -n "$dir" ] && cd "$dir" || exit 1',
	'for s in */; do s="${s%/}"; case "$s" in',
	'mysql|performance_schema|information_schema|sys|lost+found|"#"*) continue;; esac',
	'[ -z "$(ls -A "$s" | grep -vx db.opt)" ] || echo "schema:$s"; done',
	'echo "own:$(val DATABASE)"; echo done'
].join('\n');
/** What the script said: the schemas in no dump; null when it did not come to its end. */
export function otherSchemas(lines: readonly string[]): string[] | null {
	if (!lines.includes('done')) return null;
	const after = (p: string) => lines.flatMap((l) => (l.startsWith(p) ? [l.slice(p.length)] : []));
	// the server spells other characters than letters and digits as @ and four hex digits
	const name = (folder: string) =>
		folder.replace(/@([0-9a-f]{4})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
	const own = after('own:').map((n) => n.toLowerCase());
	return after('schema:')
		.map(name)
		.filter((n) => !own.includes(n.toLowerCase()));
}

const POSTGRES_LOGIN = [
	// the official image trusts its own socket; others (bitnami) ask for the password there too
	'PGPASSWORD="${PGPASSWORD:-${POSTGRES_PASSWORD:-${POSTGRESQL_POSTGRES_PASSWORD:-${POSTGRESQL_PASSWORD:-}}}}"',
	// or in the file its *_FILE twin names
	'for f in "${POSTGRES_PASSWORD_FILE:-}" "${POSTGRESQL_POSTGRES_PASSWORD_FILE:-}" "${POSTGRESQL_PASSWORD_FILE:-}"; do',
	'[ -z "$PGPASSWORD" ] && [ -n "$f" ] && PGPASSWORD="$(cat "$f")"; done',
	'[ -z "$PGPASSWORD" ] || export PGPASSWORD'
];
/** Shell lines run inside the database's container, so no password ever leaves it. */
export const DUMP_SCRIPT: Record<DockerEngine, string> = {
	postgres: [
		...POSTGRES_LOGIN,
		'exec pg_dumpall -U "${POSTGRES_USER:-postgres}" --clean --if-exists'
	].join('\n'),
	mysql: [
		...MYSQL_LOGIN,
		'bin="$(command -v mariadb-dump || command -v mysqldump)"',
		'exec "$bin" -u"$user" --single-transaction --no-tablespaces --routines --events --triggers $what'
	].join('\n')
};

/** The smallest question with the same login: whether the server answers at all. */
const ASK_SCRIPT: Record<DockerEngine, string> = {
	postgres: [
		...POSTGRES_LOGIN,
		'exec psql -U "${POSTGRES_USER:-postgres}" -d postgres -tAc "select 1"'
	].join('\n'),
	mysql: [
		...MYSQL_LOGIN,
		'bin="$(command -v mariadb || command -v mysql)"',
		'exec "$bin" -u"$user" -e "select 1"'
	].join('\n')
};

const KINDS_AWK = `${ALTER_AWK}
{ print }
/^CREATE DATABASE / {
	split($0, part, "\`")
	if (part[2] !~ /^(mysql|sys|information_schema|performance_schema)$/) {
		line = alter($0, part[2])
		if (line != "") print line
	}
}`;
/** The other way round; `file` is fed to its standard input. A single error fails the whole load. */
export const LOAD_SCRIPT: Record<DockerEngine, string> = {
	// the role that loads the dump cannot drop or create itself; byte by byte, as text: GNU grep
	// ends at the first letter that is no UTF-8 and leaves the rest of the rows out
	postgres: [
		...POSTGRES_LOGIN,
		'u="${POSTGRES_USER:-postgres}"',
		'LC_ALL=C grep -avxE "(DROP ROLE IF EXISTS|CREATE ROLE) \\"?$u\\"?;" |',
		'psql -q -v ON_ERROR_STOP=1 -U "$u" -d postgres >/dev/null'
	].join('\n'),
	mysql: [
		...MYSQL_LOGIN,
		'bin="$(command -v mariadb || command -v mysql)"',
		// a database the image made from its variables is there already, and `CREATE DATABASE IF NOT
		// EXISTS` leaves it the collation of the server: it gets the one the dump names
		`known=$("$bin" -u"$user" -N -B -e "${COLLATIONS}" </dev/null) || exit 1; export known`,
		`kinds() { LC_ALL=C awk '${KINDS_AWK}' || echo "the dump could not be read;"; }`,
		// accounts that came with the dump count only after this
		'{ kinds; [ "$user" = root ] && echo "FLUSH PRIVILEGES;"; true; } | "$bin" -u"$user"'
	].join('\n')
};
/** Over TCP: while an image sets a new database up, it answers on its socket only. */
export const READY_SCRIPT: Record<DockerEngine, string> = {
	postgres: 'pg_isready -q -h 127.0.0.1',
	mysql:
		'bin="$(command -v mariadb-admin || command -v mysqladmin)"; "$bin" -h127.0.0.1 ping >/dev/null 2>&1'
};

export const askOf = (d: DockerDatabase) => ({
	id: d.containerName,
	cmd: ['sh', '-c', ASK_SCRIPT[d.engine]],
	env: []
});

/**
 * What the dump of a database is called: its service. Several containers of one service each have data
 * of their own; under one name a restore could not tell whose dump is whose.
 */
export const dumpName = (source: Pick<DockerSource, 'databases'>, d: DockerDatabase): string =>
	source.databases.filter((x) => x.service === d.service).length > 1 ? d.containerName : d.service;

export function dumpStdin(
	d: DockerDatabase,
	name = d.service
): { stdinCommand: string[]; stdinFilename: string } {
	return {
		stdinCommand: ['docker', 'exec', d.containerName, 'sh', '-c', DUMP_SCRIPT[d.engine]],
		stdinFilename: `docker/${name}.sql`
	};
}

const isOwn = (c: DockerContainer): boolean =>
	c.labels['atc.kind'] === 'container' && !c.composeProject;

type Detail = OpResult<'docker.container.inspect'>;

/** What `createContainer` needs to build the same container again. */
export function specOf(c: Detail): ContainerCreateInput {
	const form = containerForm(c);
	const published = c.ports.filter((p) => p.host !== null);
	return {
		name: c.name,
		image: c.image,
		cmd: c.cmd,
		env: Object.fromEntries(
			c.env
				.filter((e) => !c.imageEnv.includes(e))
				.map((e) => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)])
		),
		// a port bound on IPv4 and IPv6 is listed twice
		ports: [...new Map(published.map((p) => [`${p.host}/${p.proto}`, p])).values()].map((p) => ({
			container: p.container,
			host: p.host!,
			proto: p.proto === 'udp' ? ('udp' as const) : ('tcp' as const)
		})),
		volumes: c.mounts
			.filter((x) => x.type === 'volume')
			.map((x) => ({ name: x.source, path: x.destination })),
		restartPolicy: form.restartPolicy,
		networks: form.networks,
		memoryBytes: c.memoryBytes ?? 0,
		nanoCpus: c.nanoCpus ?? 0
	};
}

/** `details`: container name → what the engine says about it. */
export function dockerSources(
	stacks: readonly { name: string }[],
	containers: readonly DockerContainer[],
	volumes: readonly DockerVolume[],
	details: ReadonlyMap<string, Detail>,
	/** Folder on the server → the database whose files it holds. */
	kinds: ReadonlyMap<string, DataKind> = new Map()
): DockerSource[] {
	const pathOf = new Map(volumes.map((v) => [v.name, v.mountpoint]));
	const projectOf = new Map(volumes.map((v) => [v.name, v.labels[COMPOSE_LABEL]]));
	const mounted = (c: DockerContainer) =>
		(details.get(c.name)?.mounts ?? []).filter((x) => x.type === 'volume' && pathOf.has(x.source));
	/** The folder on the server behind a mount, and what its files tell of. */
	const kindOf = (x: Detail['mounts'][number]): DataKind | undefined =>
		kinds.get(x.type === 'volume' ? (pathOf.get(x.source) ?? '') : x.source);
	const dataMounts = (c: DockerContainer) =>
		(details.get(c.name)?.mounts ?? []).filter(
			(x) => (x.type === 'volume' && pathOf.has(x.source)) || x.type === 'bind'
		);
	/** The engine of a container: by its name, else by the files it keeps. */
	const engineFor = (c: DockerContainer): DockerEngine | null => {
		const named = engineOf(c.image);
		if (named || LIVE_ONLY.test(imageName(c.image))) return named;
		const told = dataMounts(c)
			.map(kindOf)
			.find((k) => k === 'postgres' || k === 'mysql');
		return told === 'postgres' || told === 'mysql' ? told : null;
	};
	const databasesOf = (list: readonly DockerContainer[]): DockerDatabase[] =>
		list.flatMap((c) => {
			const engine = engineFor(c);
			// files of a stopped database are complete: they are copied like any other volume
			if (!engine || c.state !== 'running') return [];
			// Its data: where the files of the engine are, wherever the image keeps them; where
			// the files tell nothing (a database not set up yet, an agent that cannot say), the
			// path the official image uses. A name alone makes no database: an exporter is none.
			const all = dataMounts(c);
			const byFiles = all.filter((x) => kindOf(x) === engine);
			const data =
				byFiles.length > 0 ? byFiles : all.filter((x) => DATA_DIRS[engine].test(x.destination));
			const own = data.filter((x) => x.type === 'volume');
			const folders = data.filter((x) => x.type === 'bind').map((x) => x.source);
			return own.length + folders.length === 0
				? []
				: [
						{
							service: c.labels[SERVICE_LABEL] ?? c.name,
							containerName: c.name,
							engine,
							volumes: own.map((x) => x.source),
							...(folders.length > 0 ? { folders } : {})
						}
					];
		});
	const liveOf = (list: readonly DockerContainer[]): { live?: string[] } => {
		// by name, and whatever keeps the files of a store that cannot be dumped here
		const live = list
			.filter(
				(c) =>
					c.state === 'running' &&
					(LIVE_ONLY.test(imageName(c.image)) ||
						(!engineFor(c) && dataMounts(c).some((x) => kindOf(x) === 'other')))
			)
			.map((c) => c.labels[SERVICE_LABEL] ?? c.name);
		return live.length > 0 ? { live } : {};
	};
	/**
	 * The stack's own volumes by label, so that one that is down is covered as well, and the ones its
	 * services use that were made by hand. Nameless ones do not outlive their container.
	 */
	const volumesFor = (stack: string, list: readonly DockerContainer[]) => {
		const used = new Set(list.flatMap((c) => mounted(c).map((x) => x.source)));
		return volumes.filter(
			(v) =>
				projectOf.get(v.name) === stack ||
				(used.has(v.name) && !projectOf.get(v.name) && !/^[0-9a-f]{64}$/.test(v.name))
		);
	};
	const pinned = (
		list: readonly DockerContainer[]
	): Pick<DockerSource, 'images' | 'mixedImages'> => {
		const own = list.flatMap((c) => details.get(c.name) ?? []);
		const pins = pinsOf(own);
		const { mixed } = pinDoubts(own);
		return {
			...(Object.keys(pins).length ? { images: pins } : {}),
			...(mixed.length ? { mixedImages: mixed } : {})
		};
	};
	const sources: DockerSource[] = [
		...stacks.map((s) => ({
			kind: 'stack' as const,
			...pinned(containers.filter((c) => c.composeProject === s.name)),
			name: s.name,
			volumes: volumesFor(
				s.name,
				containers.filter((c) => c.composeProject === s.name)
			),
			...liveOf(containers.filter((c) => c.composeProject === s.name)),
			databases: databasesOf(containers.filter((c) => c.composeProject === s.name))
		})),
		...containers.filter(isOwn).map((c) => ({
			kind: 'container' as const,
			...pinned([c]),
			name: c.name,
			volumes: volumes.filter((v) => mounted(c).some((x) => x.source === v.name)),
			databases: databasesOf([c]),
			...liveOf([c]),
			...(details.has(c.name) ? { spec: specOf(details.get(c.name)!) } : {})
		}))
	].map((s) => ({
		...s,
		volumes: s.volumes.map((v) => ({
			name: v.name,
			path: v.mountpoint,
			...(s.kind === 'stack' && projectOf.get(v.name) !== s.name ? { external: true } : {}),
			...(Object.keys(v.options ?? {}).length > 0 ? { outside: true } : {})
		}))
	}));
	return sources;
}

/** The run kind and the first tag of everything that belongs to a source. */
export const sourceTag = (s: Pick<DockerSource, 'kind' | 'name'>): string => `${s.kind}:${s.name}`;
export const serviceTag = (service: string): string => `service:${service}`;
