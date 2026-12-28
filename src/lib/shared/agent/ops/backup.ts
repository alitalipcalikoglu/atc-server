// What the agent can be asked about restic and remote disks. Part of ops.ts, which everything imports.
import { z } from 'zod';
import {
	nonNeg,
	absPath,
	resticTag,
	resticRepo,
	remoteDiskName,
	remoteDisk,
	remoteDiskStatus,
	resticPolicy,
	resticSnapshot
} from './schemas.ts';

export const backupOps = {
	// ---- restic backups (official pinned binary in /opt/atc-server/bin) -----------------------
	'restic.status': {
		params: z.object({}).strict(),
		result: z.object({ installed: z.boolean(), version: z.string().nullable() })
	},
	'restic.install': {
		// Job: downloads the pinned release for this arch, verifies SHA256SUMS, installs the binary.
		params: z.object({}).strict(),
		result: z.object({ ok: z.literal(true), version: z.string() })
	},
	'restic.init': {
		/**
		 * `ownFolder`: a folder that already holds other files gets the repository in a folder of its
		 * own; `path` is where it ended up. `path` and `mount` are null for repositories off this server.
		 * `setAside`: a repository there that the password does not open is renamed, never deleted, and
		 * a new one takes its place; `movedTo` is the old one's new path.
		 */
		params: z
			.object({
				repo: resticRepo,
				ownFolder: z.boolean().optional(),
				setAside: z.boolean().optional()
			})
			.strict(),
		result: z.object({
			ok: z.literal(true),
			id: z.string().nullable(),
			existed: z.boolean(),
			path: z.string().nullable(),
			mount: z.string().nullable(),
			movedTo: z.string().optional(),
			/** Of a backup server: whether it refuses to delete what is in it. */
			appendOnly: z.boolean().optional()
		})
	},
	'restic.open': {
		/** Reaches the repository and opens it with its password; creates nothing. */
		params: z.object({ repo: resticRepo }).strict(),
		result: z.object({
			ok: z.literal(true),
			mount: z.string().nullable(),
			/** Of a backup server: whether it refuses to delete what is in it. */
			appendOnly: z.boolean().optional()
		})
	},
	'restic.wipe': {
		/** Deletes the files of a repository on a disk of this server; other files there stay. */
		params: z.object({ repo: resticRepo }).strict(),
		result: z.object({ ok: z.literal(true), path: z.string() })
	},
	'rclone.install': {
		params: z.object({}).strict(),
		result: z.object({ ok: z.literal(true), version: z.string() })
	},
	'remotedisk.apply': {
		// Job: installs what is missing, tries the connection, then writes the unit and mounts; streams
		// `log` { line }. Nothing is changed when the trial fails.
		params: z.object({ disk: remoteDisk, create: z.boolean() }).strict(),
		// `warnings`: what stays wrong beside a disk that works (the job's log has them too)
		result: z.object({ ok: z.literal(true), warnings: z.array(z.string()).max(20).optional() })
	},
	'remotedisk.status': {
		// `pending: false` leaves the files still waiting to be sent uncounted (reported as 0): that
		// count searches the disk's whole cache, which the alert rules asked for every minute
		params: z
			.object({ names: z.array(remoteDiskName).max(200), pending: z.boolean().default(true) })
			.strict(),
		result: z.object({ disks: z.array(remoteDiskStatus) })
	},
	'remotedisk.reconnect': {
		params: z.object({ name: remoteDiskName }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'remotedisk.remove': {
		params: z.object({ name: remoteDiskName }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'restic.backup': {
		// Job: streams `progress` { percent, filesDone, bytesDone, totalBytes } and `log` lines; the
		// summary comes back as the result. With `stdinCommand` the data is the command's stdout.
		params: z
			.object({
				repo: resticRepo,
				paths: z.array(absPath).max(1000).default([]),
				exclude: z.array(z.string().max(300)).max(1000).default([]),
				tags: z.array(resticTag).max(10).default([]),
				stdinCommand: z.array(z.string().max(2000)).min(1).max(50).optional(),
				/** Secrets for the stdin command: written to a root-only file whose path replaces the
				 *  `{envFile}` placeholder in `stdinCommand` (e.g. `docker exec --env-file {envFile} …`). */
				stdinEnv: z.record(z.string().regex(/^[A-Z_][A-Z0-9_]*$/), z.string().max(8192)).optional(),
				stdinFilename: z.string().max(200).optional(),
				/** The data itself, when it is a text the panel has (it goes through a file, not argv). */
				stdinText: z.string().max(1_000_000).optional(),
				host: z.string().max(64).optional()
			})
			.strict()
			.refine((p) => !(p.stdinText !== undefined && p.stdinCommand), {
				message: 'stdinText or stdinCommand, not both'
			}),
		result: z.object({
			ok: z.literal(true),
			snapshotId: z.string().nullable(),
			filesNew: nonNeg,
			filesChanged: nonNeg,
			filesUnmodified: nonNeg,
			dataAdded: nonNeg,
			totalBytesProcessed: nonNeg,
			totalFilesProcessed: nonNeg,
			durationSec: z.number(),
			warnings: z.array(z.string())
		})
	},
	'restic.snapshot-list': {
		// Every snapshot carrying all of `tags`, as `progress` events
		// `{ snapshots }` of at most 500 and a quarter of a frame; the result is how many there were.
		params: z.object({ repo: resticRepo, tags: z.array(resticTag).max(10).default([]) }).strict(),
		result: z.object({ count: nonNeg })
	},
	'restic.snapshot': {
		// One snapshot by id or prefix; null when the repository has none.
		params: z.object({ repo: resticRepo, id: z.string().regex(/^[a-f0-9]{8,64}$/) }).strict(),
		result: z.object({ snapshot: resticSnapshot.nullable() })
	},
	'restic.forget': {
		// Job (prune can take long): applies the policy per tag group, optionally prunes.
		params: z
			.object({
				repo: resticRepo,
				policy: resticPolicy,
				tags: z.array(resticTag).max(10).default([]),
				prune: z.boolean().default(true),
				dryRun: z.boolean().default(false)
			})
			.strict(),
		result: z.object({ ok: z.literal(true), removed: nonNeg, kept: nonNeg })
	},
	'restic.forget-snapshots': {
		// Job: forgets the given snapshots by id and (with `prune`) drops the data only they used.
		params: z
			.object({
				repo: resticRepo,
				/** None, with `prune`: only the data snapshots let go of earlier left behind goes. */
				snapshots: z.array(z.string().regex(/^[0-9a-f]{8,64}$/)).max(100),
				prune: z.boolean().default(true)
			})
			.strict()
			.refine((p) => p.snapshots.length > 0 || p.prune, 'nothing to do'),
		result: z.object({ ok: z.literal(true), removed: nonNeg })
	},
	'restic.repair': {
		// Job: mends what a check found. `index` builds the index anew from the packs that are there;
		// `snapshots` writes the snapshots that point at lost data again without it.
		params: z.object({ repo: resticRepo, what: z.enum(['index', 'snapshots']) }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'restic.check': {
		// Job: structure check plus an optional rotating read-data subset (e.g. "3/12").
		params: z
			.object({
				repo: resticRepo,
				readDataSubset: z
					.string()
					.regex(/^\d+\/\d+$|^\d+%$/)
					.optional()
			})
			.strict(),
		result: z.object({
			ok: z.literal(true),
			errors: nonNeg,
			suggestPrune: z.boolean(),
			suggestRepairIndex: z.boolean()
		})
	},
	'restic.restore': {
		// Job: restores a snapshot (or paths inside it) under `target`, which must be an empty or new dir.
		params: z
			.object({
				repo: resticRepo,
				snapshot: z.string().regex(/^[0-9a-f]{8,64}$|^latest$/),
				target: absPath,
				include: z.array(z.string().max(500)).max(50).default([])
			})
			.strict(),
		result: z.object({ ok: z.literal(true), filesRestored: nonNeg, bytesRestored: nonNeg })
	},
	'restic.dump': {
		// Writes one file of a snapshot to `outFile` (0600 root): used to pull a DB dump out of the repo.
		params: z
			.object({
				repo: resticRepo,
				snapshot: z.string().regex(/^[0-9a-f]{8,64}$|^latest$/),
				path: z.string().min(1).max(500),
				outFile: absPath
			})
			.strict(),
		result: z.object({ ok: z.literal(true), bytes: nonNeg })
	},
	'restic.stats': {
		params: z.object({ repo: resticRepo }).strict(),
		result: z.object({
			totalSize: nonNeg,
			totalFileCount: nonNeg,
			snapshotsCount: nonNeg,
			rawSize: nonNeg.nullable(),
			/** The second count failed: `totalSize` is what the repository stores, no files counted. */
			incomplete: z.boolean().optional()
		})
	},
	'restic.unlock': {
		params: z.object({ repo: resticRepo }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'restic.cache': {
		// The copies of the metadata of the repositories restic keeps on the system disk. `clear`
		// removes them (refused while a restic runs); a remote repository reads its own again.
		params: z.object({ clear: z.boolean().default(false) }).strict(),
		result: z.object({ bytes: nonNeg, cleared: z.boolean() })
	}
} as const;
