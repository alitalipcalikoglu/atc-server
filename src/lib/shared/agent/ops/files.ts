// What the agent can be asked about files, SQLite copies and app folders. Part of ops.ts, which everything imports.
import { z } from 'zod';
import {
	nonNeg,
	absPath,
	fsEntry,
	unixName,
	FS_LIST_MAX,
	FS_REALPATH_MAX,
	DOWNLOAD_WINDOW_MAX
} from './schemas.ts';
import { SORT_KEYS } from '../../fs-sort.ts';
import { MAX_FRAME_BYTES, UPLOAD_CHUNK_CHARS } from '../protocol.ts';

export const filesOps = {
	// ---- files (root) ----------------------------------------------------------------------------
	'fs.list': {
		/**
		 * One page of a directory, in the given order: sorted by name the agent stats only the page,
		 * so a directory of a million files costs a name list, not a million `lstat`s.
		 */
		params: z
			.object({
				path: absPath,
				hidden: z.boolean().default(true),
				/** Name ascending, the whole directory up to FS_LIST_MAX when left out. */
				sort: z.enum(SORT_KEYS).optional(),
				order: z.enum(['asc', 'desc']).optional(),
				offset: z.number().int().min(0).optional(),
				limit: z.number().int().min(1).max(FS_LIST_MAX).optional()
			})
			.strict(),
		result: z.object({
			path: z.string(),
			total: nonNeg,
			entries: z.array(fsEntry),
			/**
			 * False for a directory past FS_SORT_MAX entries (see FS_SORT_MAX): paged in the
			 * order it is stored on disk, whatever `sort` asked. Left out means sorted.
			 */
			sorted: z.boolean().optional()
		})
	},
	/** `id`: `dev:ino`, what the path is (a restore's undo removes only the folder it made). */
	'fs.stat': {
		params: z.object({ path: absPath }).strict(),
		result: fsEntry.extend({ id: z.string().optional() })
	},
	/**
	 * Where each path is on disk: symbolic links followed; a path that does not exist yet is its
	 * nearest existing parent's real path plus the rest. The panel's path claims compare these.
	 */
	'fs.realpath': {
		params: z
			.object({
				paths: z.array(absPath).min(1).max(FS_REALPATH_MAX),
				/** Asks as well which of them somebody other than root can lead elsewhere. */
				ways: z.boolean().optional()
			})
			.strict(),
		result: z.object({ paths: z.array(z.string()), loose: z.array(z.string()).optional() })
	},
	/** The SHA-256 of each file, in the order asked; null: not there, not a file, or too large. */
	'fs.hashes': {
		params: z
			.object({
				paths: z.array(absPath).min(1).max(FS_REALPATH_MAX),
				maxBytes: z
					.number()
					.int()
					.min(1)
					.max(8 * 1024 * 1024)
			})
			.strict(),
		result: z.object({ hashes: z.array(z.string().nullable()) })
	},
	'fs.read': {
		params: z
			.object({
				path: absPath,
				maxBytes: z
					.number()
					.int()
					.min(1)
					.max(8 * 1024 * 1024)
					.default(2 * 1024 * 1024)
			})
			.strict(),
		result: z.object({
			path: z.string(),
			size: nonNeg,
			mtime: z.string(),
			/** What fs.write's `expectedVersion` takes (an agent before 1.44.0 sends none). */
			version: z.string().optional(),
			content: z.string(),
			encoding: z.enum(['utf8', 'base64']),
			truncated: z.boolean(),
			binary: z.boolean(),
			/** Text in another encoding: `content` lost letters and must not be written back. */
			lossy: z.boolean().optional()
		})
	},
	'fs.write': {
		// Atomic: temp file + rename. `expectedMtime` detects a concurrent external edit; `createOnly` refuses to overwrite.
		params: z
			.object({
				path: absPath,
				// what a message has room for beside it; more goes through an upload
				content: z.string().max(MAX_FRAME_BYTES - 64 * 1024),
				encoding: z.enum(['utf8', 'base64']).default('utf8'),
				mode: z.number().int().min(0).max(0o7777).optional(),
				createOnly: z.boolean().default(false),
				expectedMtime: z.string().optional(),
				/** `version` of the file as it was read (fs.read): a save over a changed file is refused. */
				expectedVersion: z.string().max(80).optional(),
				/** Of whoever else writes there: no folder between this one and the file may be a link. */
				below: absPath.optional()
			})
			.strict(),
		result: z.object({
			ok: z.literal(true),
			size: nonNeg,
			mtime: z.string(),
			version: z.string().optional()
		})
	},
	'fs.mkdir': {
		params: z
			.object({ path: absPath, mode: z.number().int().min(0).max(0o7777).optional() })
			.strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'fs.sync': {
		// The file systems these paths lie on write out what waits in memory; for a path not there its
		// folder counts. Fails when a disk refuses.
		params: z.object({ paths: z.array(absPath).max(1000) }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'fs.rename': {
		params: z
			.object({
				from: absPath,
				to: absPath,
				overwrite: z.boolean().default(false),
				/** The folders on the way have to be themselves, none of them a link. */
				real: z.boolean().optional()
			})
			.strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'fs.transfer': {
		// Job: streams `progress` { bytes, total }. Copies or moves to any disk; `to` is the new full path.
		params: z
			.object({
				from: absPath,
				to: absPath,
				move: z.boolean(),
				/** The folders on the way to `to` have to be themselves, none of them a link. */
				real: z.boolean().optional()
			})
			.strict(),
		result: z.object({
			ok: z.literal(true),
			bytes: nonNeg,
			files: nonNeg,
			/** Entries whose owner, mode or times the target disk did not take, with the first reason. */
			skipped: z.object({ count: nonNeg, reason: z.string() }).optional()
		})
	},
	'fs.delete': {
		params: z
			.object({
				paths: z.array(absPath).min(1).max(1000),
				recursive: z.boolean().default(false),
				/** The folders between this one and the paths must be themselves, none of them a link. */
				below: absPath.optional()
			})
			.strict(),
		result: z.object({ ok: z.literal(true), deleted: nonNeg })
	},
	'fs.chmod': {
		params: z
			.object({
				path: absPath,
				mode: z.number().int().min(0).max(0o7777),
				recursive: z.boolean().default(false)
			})
			.strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'fs.chmodTree': {
		// The recursive half of `fs.chmod`: the agent runs it as a worker of its own. Links are left
		// alone, nothing outside the tree is touched.
		params: z.object({ path: absPath, mode: z.number().int().min(0).max(0o7777) }).strict(),
		result: z.object({ ok: z.literal(true), changed: nonNeg })
	},
	'fs.chown': {
		params: z
			.object({
				path: absPath,
				user: z.string().max(64),
				group: z.string().max(64).optional(),
				recursive: z.boolean().default(false)
			})
			.strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'fs.strayLinks': {
		// Symbolic links below a folder that lead out of it; with `site` also the ones that end
		// inside it at a name a static site does not serve (site-hidden.ts).
		params: z.object({ path: absPath, site: z.boolean().default(false) }).strict(),
		result: z.object({
			links: z.array(z.object({ path: z.string(), target: z.string() })).max(20)
		})
	},
	'sqlite.copies': {
		// Clears `target` and puts a whole copy of every SQLite file under `roots` there, at its own
		// absolute path below it. A file that could not be copied comes back with the reason.
		params: z
			.object({
				roots: z.array(absPath).max(2000),
				exclude: z.array(absPath).max(2000),
				/** Folders under an excluded one that count all the same: the live release. */
				keep: z.array(absPath).max(2000).default([]),
				target: absPath
			})
			.strict(),
		result: z.object({
			files: z.array(z.object({ path: z.string(), bytes: nonNeg, error: z.string().optional() }))
		})
	},
	'sqlite.putBack': {
		// The other way round: every file under `from` takes the place of the one under `to`.
		params: z.object({ from: absPath, to: absPath }).strict(),
		/** `skipped`: copies that were not put in place, each with why. */
		result: z.object({
			files: z.array(z.string()),
			skipped: z.array(z.object({ path: z.string(), reason: z.string() })).default([])
		})
	},
	'apps.secure': {
		// Gives an app's folder to root (sticky) so that its account changes its own files only.
		params: z.object({ dir: absPath, user: unixName }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'fs.download': {
		// Streams `log` events { chunk: base64 } (256 KiB each): the whole file, or `length` bytes
		// from `offset`. The panel asks piece by piece, as fast as the browser takes them: sent whole,
		// a big file waited in the panel's memory for a slow reader.
		params: z
			.object({
				path: absPath,
				offset: nonNeg.default(0),
				length: z.number().int().min(1).max(DOWNLOAD_WINDOW_MAX).optional(),
				/** The file lies where somebody else writes: a link in its place is refused. */
				plain: z.boolean().optional()
			})
			.strict(),
		/** `size` and `sha256` are of what was sent; `total` is the size of the file. */
		result: z.object({ size: nonNeg, sha256: z.string(), total: nonNeg })
	},
	'fs.uploadBegin': {
		params: z
			.object({
				path: absPath,
				size: nonNeg,
				mode: z.number().int().min(0).max(0o7777).optional(),
				overwrite: z.boolean().default(false)
			})
			.strict(),
		result: z.object({ uploadId: z.string() })
	},
	'fs.uploadChunk': {
		params: z
			.object({ uploadId: z.string().min(1).max(64), data: z.string().max(UPLOAD_CHUNK_CHARS) })
			.strict(),
		result: z.object({ received: nonNeg })
	},
	'fs.uploadEnd': {
		params: z
			.object({ uploadId: z.string().min(1).max(64), abort: z.boolean().default(false) })
			.strict(),
		result: z.object({ ok: z.literal(true), size: nonNeg })
	},
	'fs.extract': {
		// Job: streams `progress` { entries } and `log` { line }. Zip-slip safe; expansion cap max(2 GB, 100 × archive size).
		params: z
			.object({
				archive: absPath,
				dest: absPath,
				stripTop: z.boolean().default(false),
				/**
				 * Of whoever else writes there: `dest` is made new, and no folder between this one and it
				 * may be a link.
				 */
				below: absPath.optional()
			})
			.strict(),
		result: z.object({ ok: z.literal(true), entries: nonNeg, bytes: nonNeg })
	},
	'fs.compress': {
		params: z
			.object({
				paths: z.array(absPath).min(1).max(1000),
				archive: absPath,
				format: z.enum(['zip', 'tar.gz'])
			})
			.strict(),
		result: z.object({ ok: z.literal(true), size: nonNeg })
	},
	'disk.parts': {
		/**
		 * What named groups of folders take of the main disk. Links are followed; a folder on another
		 * disk takes nothing of this one, and one inside another group's counts for its own group only.
		 * `docker` names the group Docker's data folder belongs to, wherever that was moved.
		 */
		params: z
			.object({
				parts: z.record(z.string().max(40), z.array(absPath).max(200)),
				docker: z.string().max(40).optional()
			})
			.strict(),
		/** Null: could not be measured. `incomplete`: these take at least that, not all could be read. */
		result: z.object({
			parts: z.record(z.string(), nonNeg.nullable()),
			incomplete: z.array(z.string())
		})
	},
	'fs.du': {
		/**
		 * `files: false` skips the file count (a second walk of the tree); `files` is then 0. `onDisk`:
		 * what the folder takes of its own disk (holes and other mounts do not count), not the length of
		 * its files.
		 */
		params: z
			.object({ path: absPath, files: z.boolean().optional(), onDisk: z.boolean().optional() })
			.strict(),
		/** `incomplete`: a part of the tree could not be read; the figures are what was read. */
		result: z.object({ bytes: nonNeg, files: nonNeg, incomplete: z.boolean().optional() })
	},
	'fs.search': {
		params: z
			.object({
				path: absPath,
				query: z.string().min(1).max(200),
				limit: z.number().int().min(1).max(1000).default(200)
			})
			.strict(),
		result: z.object({
			matches: z.array(
				z.object({ path: z.string(), type: z.enum(['file', 'dir', 'symlink', 'other']) })
			),
			truncated: z.boolean(),
			/** Folders that could not be read, or the walk ended in an error: matches may be missing. */
			incomplete: z.boolean().default(false)
		})
	}
} as const;
