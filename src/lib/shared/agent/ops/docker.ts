// What the agent can be asked about Docker. Part of ops.ts, which everything imports.
import { z } from 'zod';
import {
	nonNeg,
	absPath,
	dockerId,
	registryAccount,
	dockerName,
	dockerPort,
	dockerContainer,
	dockerNetwork
} from './schemas.ts';
import { UNLIMITED_MS } from '../protocol.ts';

/** Characters a command in a container gets as text (`docker.exec`). */
export const EXEC_STDIN_MAX = 256 * 1024;

export const dockerOps = {
	// ---- docker (Engine API over /var/run/docker.sock; root-only, never exposed to users) ---------
	'docker.status': {
		params: z.object({}).strict(),
		result: z.object({
			installed: z.boolean(),
			running: z.boolean(),
			version: z.string().nullable(),
			apiVersion: z.string().nullable(),
			containers: z.object({ total: nonNeg, running: nonNeg }),
			images: nonNeg,
			/** Docker's data folder (`data-root`) as Docker says it; absent while it does not answer. */
			dataRoot: absPath.optional(),
			/** `live-restore`: the containers run on while Docker itself is restarted or upgraded. */
			keepsRunning: z.boolean().optional(),
			/** The server is part of a swarm, where `live-restore` cannot be used. */
			swarm: z.boolean().optional()
		})
	},
	'docker.install': {
		// Job: official Docker apt repository (docs.docker.com/engine/install/ubuntu), streams `log` lines.
		params: z.object({}).strict(),
		result: z.object({ ok: z.literal(true), version: z.string().nullable() })
	},
	'docker.containers': {
		/**
		 * `images: false`: the image of each container as the engine lists it. The name behind a bare
		 * image id and whether a newer copy waits cost up to three more questions per container; who
		 * only wants addresses and states does not ask them.
		 */
		params: z
			.object({
				all: z.boolean().default(true),
				managed: z.boolean().default(false),
				images: z.boolean().optional()
			})
			.strict(),
		result: z.object({ containers: z.array(dockerContainer) })
	},
	'docker.container.stopAsked': {
		params: z.object({ id: dockerId }).strict(),
		result: z.object({ asked: z.boolean() })
	},
	'docker.container.inspect': {
		params: z.object({ id: dockerId }).strict(),
		result: z.object({
			id: z.string(),
			name: z.string(),
			image: z.string(),
			state: z.string(),
			status: z.string(),
			created: z.string(),
			startedAt: z.string().nullable(),
			exitCode: nonNeg.nullable(),
			/** The kernel ended it because memory ran out. */
			oomKilled: z.boolean().optional(),
			restartPolicy: z.string(),
			env: z.array(z.string()),
			/** Environment defaults of the image the container was created from. */
			imageEnv: z.array(z.string()),
			/** Command set on the container itself; empty when it runs the image's default. */
			cmd: z.array(z.string()),
			labels: z.record(z.string(), z.string()),
			ports: z.array(dockerPort),
			mounts: z.array(z.object({ type: z.string(), source: z.string(), destination: z.string() })),
			networks: z.array(z.string()),
			/** Limits of the container; 0 or absent: none. */
			memoryBytes: nonNeg.optional(),
			nanoCpus: nonNeg.optional(),
			tty: z.boolean(),
			health: z.string().nullable(),
			/** Id of the image the container runs, and its `repo@sha256:…` digests (none: built here). */
			imageId: z.string().optional(),
			imageDigests: z.array(z.string()).optional()
		})
	},
	'docker.container.action': {
		params: z
			.object({
				id: dockerId,
				action: z.enum(['start', 'stop', 'restart', 'kill', 'remove']),
				timeoutSec: z.number().int().min(1).max(600).default(10),
				/** Of a stop: it is started again soon. Refused where that start would be. */
				comesBack: z.boolean().optional()
			})
			.strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'docker.container.rename': {
		params: z.object({ id: dockerId, name: dockerName }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'docker.container.create': {
		// Panel-managed containers: loopback-only port bindings, atc.managed label, unless-stopped.
		params: z
			.object({
				name: dockerName,
				image: z.string().min(1).max(200),
				env: z.record(z.string().max(128), z.string().max(8192)).default({}),
				cmd: z.array(z.string().max(8192)).max(50).optional(),
				labels: z.record(z.string().max(128), z.string().max(512)).default({}),
				ports: z
					.array(
						z.object({
							container: z.number().int().min(1).max(65535),
							host: z.number().int().min(1).max(65535),
							proto: z.enum(['tcp', 'udp']).default('tcp')
						})
					)
					.max(20)
					.default([]),
				volumes: z
					.array(z.object({ name: dockerName, path: absPath }))
					.max(20)
					.default([]),
				binds: z
					.array(
						z.object({ source: absPath, target: absPath, readOnly: z.boolean().default(false) })
					)
					.max(20)
					.default([]),
				/** Folders in memory: an unnamed volume the image asks for would stay after the container. */
				tmpfs: z.array(absPath).max(5).optional(),
				network: dockerName.optional(),
				/** Joined after `network`, before the container starts. */
				extraNetworks: z.array(dockerName).max(50).optional(),
				restartPolicy: z
					.enum(['no', 'always', 'unless-stopped', 'on-failure'])
					.default('unless-stopped'),
				memoryBytes: nonNeg.optional(),
				nanoCpus: nonNeg.optional(),
				nofile: z.number().int().min(1024).max(1_048_576).optional(),
				healthcheck: z
					.object({
						test: z.array(z.string()).min(1).max(20),
						intervalSec: z.number().int().min(1).max(3600).default(10),
						retries: z.number().int().min(1).max(20).default(5)
					})
					.optional(),
				start: z.boolean().default(true)
			})
			.strict(),
		result: z.object({ ok: z.literal(true), id: z.string() })
	},
	'docker.image.pull': {
		// Job: streams `progress` { status, id?, current?, total? } from the engine.
		params: z.object({ image: z.string().min(1).max(200) }).strict(),
		result: z.object({ ok: z.literal(true), image: z.string() })
	},
	'docker.images': {
		params: z.object({}).strict(),
		result: z.object({
			images: z.array(
				z.object({
					id: z.string(),
					tags: z.array(z.string()),
					/** `repo@sha256:…` references. */
					digests: z.array(z.string()).optional(),
					size: nonNeg,
					created: z.string(),
					dangling: z.boolean()
				})
			)
		})
	},
	'docker.image.remove': {
		// Removes one image by (short) id or reference; refuses while a container uses it.
		params: z.object({ id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:/@-]{0,199}$/) }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'docker.dataKinds': {
		// Which of the folders (volumes and bound folders of containers) hold the files of a
		// database, told by the files themselves: `postgres` and `mysql` can be dumped, `other`
		// (MongoDB, LevelDB, RocksDB, LMDB) is only sound while its container is stopped.
		params: z.object({ paths: z.array(absPath).max(2000) }).strict(),
		result: z.object({
			kinds: z.array(z.object({ path: z.string(), kind: z.enum(['postgres', 'mysql', 'other']) }))
		})
	},
	'docker.volumes': {
		params: z.object({}).strict(),
		result: z.object({
			volumes: z.array(
				z.object({
					name: z.string(),
					driver: z.string(),
					mountpoint: z.string(),
					created: z.string().nullable(),
					labels: z.record(z.string(), z.string()),
					inUse: z.boolean(),
					/**
					 * The driver options of a volume that has some (NFS, CIFS, a bind, a disk): Docker
					 * mounts such a volume only while a container that uses it runs. An agent before
					 * 1.62.7 sends none.
					 */
					options: z.record(z.string(), z.string()).optional()
				})
			)
		})
	},
	/**
	 * Mounts a volume with driver options where Docker mounts it, for the time a backup reads it
	 * while no container has it mounted; `release` takes that mount off again. `held`: this call
	 * mounted it (false for an ordinary volume and for one Docker has mounted).
	 */
	'docker.volume.hold': {
		params: z.object({ name: dockerName, release: z.boolean().optional() }).strict(),
		result: z.object({ held: z.boolean() })
	},
	'docker.volume.remove': {
		params: z.object({ name: dockerName }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'docker.volume.create': {
		params: z
			.object({
				name: dockerName,
				/** The stack it belongs to: labelled as Compose does, or its next backup misses it. */
				stack: dockerName.optional()
			})
			.strict(),
		result: z.object({ ok: z.literal(true), name: z.string() })
	},
	'docker.networks': {
		/** `containers: false` skips the per-network inspect; `containers` of each network is then empty. */
		params: z.object({ containers: z.boolean().default(true) }).strict(),
		result: z.object({ networks: z.array(dockerNetwork) })
	},
	'docker.network.create': {
		// A user-defined bridge; `internal` networks have no route to the outside.
		params: z.object({ name: dockerName, internal: z.boolean().default(false) }).strict(),
		result: z.object({ ok: z.literal(true), id: z.string() })
	},
	'docker.network.remove': {
		// The built-in networks (bridge, host, none) and the panel's `atc` bridge are refused.
		params: z.object({ name: dockerName }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'docker.network.update': {
		// Docker cannot change a network in place: the empty network is removed and created again
		// under the same name with the new settings. Refused while a container is attached.
		params: z
			.object({ name: dockerName, newName: dockerName.optional(), internal: z.boolean() })
			.strict(),
		result: z.object({ ok: z.literal(true), id: z.string() })
	},
	'docker.image.tags': {
		// Docker Hub tags of one repository, newest first; "nginx" means library/nginx.
		params: z
			.object({ name: z.string().min(1).max(200), limit: nonNeg.max(100).default(50) })
			.strict(),
		result: z.object({
			tags: z.array(z.object({ name: z.string(), updatedAt: z.string().nullable() }))
		})
	},
	'docker.image.updates': {
		// Whether the registry has a newer image for each tag than the one pulled here (HEAD requests).
		params: z.object({ images: z.array(z.string().min(1).max(200)).max(50) }).strict(),
		result: z.object({
			images: z.array(
				z.object({
					image: z.string(),
					local: z.string().nullable(),
					remote: z.string().nullable(),
					update: z.boolean(),
					error: z.string().nullable()
				})
			)
		})
	},
	'docker.registries.set': {
		// The logins of private image registries, all of them at once; kept in a root-only file.
		params: z.object({ accounts: z.array(registryAccount).max(50) }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'docker.registry.check': {
		// Signs in to the registry with the login; nothing is stored.
		params: registryAccount,
		result: z.object({ ok: z.literal(true) })
	},
	'docker.image.config': {
		// Config of an image read from its registry without pulling it; a local copy is the fallback.
		// `local`: only the copy that is here, the one a container would be created from.
		params: z.object({ image: z.string().min(1).max(200), local: z.boolean().optional() }).strict(),
		result: z.object({
			/** Environment defaults of the image; only with `local`. */
			env: z.array(z.string()).optional(),
			/** Id of the copy that is here; only with `local`. */
			id: z.string().optional(),
			supported: z.boolean(),
			architectures: z.array(z.string()),
			shellOnly: z.boolean(),
			ports: z.array(z.object({ port: nonNeg, proto: z.enum(['tcp', 'udp']) })),
			volumes: z.array(z.string())
		})
	},
	'docker.image.search': {
		// Docker Hub search through the engine; `term` as typed, up to `limit` results.
		params: z
			.object({ term: z.string().min(1).max(200), limit: nonNeg.max(50).default(15) })
			.strict(),
		result: z.object({
			images: z.array(
				z.object({
					name: z.string(),
					description: z.string(),
					stars: nonNeg,
					official: z.boolean()
				})
			)
		})
	},
	/** What a cleanup of the build cache would free now: records no build is using. */
	'docker.buildCache': {
		params: z.object({}).strict(),
		result: z.object({ count: nonNeg, bytes: nonNeg })
	},
	'docker.prune': {
		// `images` removes untagged (dangling) images only; `unusedImages` every image no container uses.
		params: z
			.object({
				what: z.enum(['containers', 'images', 'unusedImages', 'volumes', 'buildCache', 'networks']),
				/** `volumes`: the ones to remove. Never all: the panel knows whose data an unused one is. */
				names: z.array(z.string().min(1).max(255)).max(10_000).optional()
			})
			.strict(),
		result: z.object({
			ok: z.literal(true),
			reclaimedBytes: nonNeg,
			deleted: nonNeg,
			/** Unused volumes left alone: unnamed, and they hold the data of a database. */
			kept: nonNeg.optional()
		})
	},
	'docker.logs': {
		params: z
			.object({
				id: dockerId,
				tail: z.number().int().min(1).max(5000).default(200),
				since: nonNeg.optional()
			})
			.strict(),
		result: z.object({
			lines: z.array(z.object({ stream: z.enum(['out', 'err']), line: z.string() }))
		})
	},
	'docker.logs.follow': {
		// Streams `log` events { stream: 'out'|'err', line, at } until aborted.
		params: z
			.object({ id: dockerId, tail: z.number().int().min(0).max(1000).default(50) })
			.strict(),
		result: z.object({ ended: z.literal(true) })
	},
	'docker.stats': {
		// One-shot stats for every running container (polled by the UI, not streamed).
		params: z.object({ ids: z.array(dockerId).max(100).optional() }).strict(),
		result: z.object({
			stats: z.array(
				z.object({
					id: z.string(),
					cpuPct: z.number(),
					memoryBytes: nonNeg,
					memoryLimit: nonNeg,
					netRx: nonNeg,
					netTx: nonNeg
				})
			)
		})
	},
	'docker.exec': {
		// Runs argv inside a container as a job: stdout to `stdoutFile` (root-owned 0600) or streamed as
		// `log` lines; stdin from `stdinFile`. Used for database dumps and restores.
		params: z
			.object({
				id: dockerId,
				// the scripts that load a dump are the longest (db-load.ts)
				cmd: z.array(z.string().max(16_000)).min(1).max(50),
				env: z.array(z.string().max(8192)).max(50).default([]),
				stdoutFile: absPath.optional(),
				/** The command is ended when it has written this much to `stdoutFile`: fails with `{ full: true }`. */
				stdoutMax: z.number().int().positive().optional(),
				stdinFile: absPath.optional(),
				/** Text for its standard input: a query, which would stand in the list of processes as an argument. */
				stdin: z.string().max(EXEC_STDIN_MAX).optional(),
				/** Standard output as it is, in pieces (`{chunk}`, base64), where a line end is part of a value. */
				raw: z.boolean().optional(),
				/** Unpacks a gzip `stdinFile` on the way; a damaged one is refused before anything runs. */
				gunzip: z.boolean().optional(),
				timeoutMs: z.number().int().min(1000).max(UNLIMITED_MS).default(600_000)
			})
			.strict(),
		result: z.object({ ok: z.literal(true), exitCode: z.number().int(), bytes: nonNeg })
	},
	'docker.network.ensure': {
		// A user-defined bridge whose published ports bind to 127.0.0.1 by default.
		params: z.object({ name: dockerName }).strict(),
		result: z.object({ ok: z.literal(true), id: z.string(), created: z.boolean() })
	},
	'docker.compose.review': {
		// A Compose file that is not installed, resolved in a folder of its own: nothing is started.
		params: z
			.object({
				yaml: z.string().max(256 * 1024),
				/** The values its variables are filled with (`.env`). */
				env: z.string().max(256 * 1024)
			})
			.strict(),
		result: z.object({
			/** `docker compose config --format json`; null: it was not resolved (`raw`, `error`). */
			resolved: z.string().nullable(),
			/** The folder it was resolved in: what its relative paths start at. */
			dir: z.string(),
			/** What the file as written is refused for. */
			raw: z.array(z.string()),
			error: z.string().nullable()
		})
	},
	'docker.compose': {
		// Job: `docker compose -p <project> --project-directory <dir> -f <file> <verb>` as root with the
		// file validated first (no privileged, host pid/network, docker.sock or binds outside dir).
		params: z
			.object({
				project: dockerName,
				dir: absPath,
				file: z
					.string()
					.regex(/^[A-Za-z0-9._-]+\.ya?ml$/)
					.default('compose.yaml'),
				/**
				 * `create`: the containers and volumes are made but nothing starts.
				 * `build`: the images the file builds, as a step of its own before the start.
				 */
				verb: z.enum(['up', 'create', 'down', 'pull', 'build', 'restart', 'ps', 'config']),
				/** With `pull`: only the images that are not here yet. */
				missing: z.boolean().optional(),
				removeVolumes: z.boolean().default(false),
				/**
				 * A file in `dir` whose variables are used in place of those of `.env`: a file is judged
				 * together with the values it is about to get.
				 */
				envFile: z
					.string()
					.regex(/^[A-Za-z0-9._-]{1,80}$/)
					.optional()
			})
			.strict(),
		// `loopback`: published ports that name no address ("<service> <port>/<protocol>"); `up` and
		// `create` bind them to 127.0.0.1, `config` names them. `open`: the same ports where this
		// Docker Compose is too old to bind them: they are open on every address.
		result: z.object({
			ok: z.literal(true),
			output: z.string(),
			/** With `ps`: what each container of the project is in. */
			services: z
				.array(
					z.object({
						service: z.string(),
						/** The container: a service may have several. */
						name: z.string(),
						state: z.string(),
						exitCode: z.number(),
						health: z.string().nullable(),
						/** How often the engine started it again by itself. */
						restarts: z.number()
					})
				)
				.optional(),
			loopback: z.array(z.string().max(400)).max(2000).optional(),
			open: z.array(z.string().max(400)).max(2000).optional()
		})
	}
} as const;
