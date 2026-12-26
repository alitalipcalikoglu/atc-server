// File operations as root. Paths are absolute and normalized by the schema; symlinks are reported, not followed
// for listing. Writes are atomic (temp + rename). Archives are extracted with zip-slip checks and an expansion cap.
import { createHash, randomUUID } from 'node:crypto';
import {
	constants as fsConstants,
	createReadStream,
	createWriteStream,
	type BigIntStats,
	type Dirent,
	type WriteStream
} from 'node:fs';
import {
	chmod,
	chown,
	lchown,
	link,
	lstat,
	mkdir,
	open,
	opendir,
	readdir,
	readFile,
	readlink,
	realpath,
	rename,
	rm,
	stat,
	unlink,
	writeFile
} from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { defineOp, type OpContext } from './registry.ts';
import { fileSystemAt, mountPoints, sameFileSystem, type FileSystem } from '../mounts.ts';
import { askDisk, isNetwork, mountsWithin } from '../../../src/lib/shared/node/disk-ask.ts';
import { exec, execLines } from '../exec.ts';
import { AgentError, UNLIMITED_MS } from '../../../src/lib/shared/agent/protocol.ts';
import {
	DEFAULT_REPO_PATH,
	FS_LIST_MAX,
	FS_SORT_MAX,
	type FsEntry,
	type OpParams
} from '../../../src/lib/shared/agent/ops.ts';
import { sortEntries } from '../../../src/lib/shared/fs-sort.ts';
import { hiddenInSite } from '../../../src/lib/shared/site-hidden.ts';
import { mapLimit } from '../../../src/lib/shared/limit.ts';
import { throwIfCancelled } from '../cancel.ts';
import { oneAtATime } from '../one-at-a-time.ts';
import { log } from '../log.ts';
import { belowFloor, cachesShort, holds, LOOK_MS, noSpace, uploadCaches } from '../disk-guard.ts';
import { chmodTree, createIn, held, O_PATH, pinDir } from '../pinned.ts';
import { runInWorker } from '../worker-process.ts';
import { isShort, type Hold } from '../../../src/lib/shared/disk-room.ts';

// ---- users/groups cache -----------------------------------------------------------------------
let idCache: { users: Map<number, string>; groups: Map<number, string>; at: number } | null = null;
async function ids() {
	if (idCache && Date.now() - idCache.at < 30_000) return idCache;
	const parse = async (file: string) => {
		const m = new Map<number, string>();
		for (const line of (await readFile(file, 'utf8').catch(() => '')).split('\n')) {
			const [name, , id] = line.split(':');
			if (name && id) m.set(Number(id), name);
		}
		return m;
	};
	idCache = {
		users: await parse('/etc/passwd'),
		groups: await parse('/etc/group'),
		at: Date.now()
	};
	return idCache;
}
/** Drop the users/groups cache (after useradd/userdel). */
export function invalidateIds() {
	idCache = null;
}
/**
 * The number of a name. One that the remembered lists do not have is looked up once more in the
 * files themselves: an account made a moment ago by something else (`useradd` in a shell, a package)
 * exists, and "not found" would be wrong for as long as the lists are remembered.
 */
async function idOf(kind: 'users' | 'groups', name: string): Promise<number | undefined> {
	if (/^\d+$/.test(name)) return Number(name);
	const find = (list: Map<number, string>): number | undefined => {
		for (const [id, n] of list) if (n === name) return id;
		return undefined;
	};
	const known = idCache;
	const id = find((await ids())[kind]);
	// read for this question already: the answer is the one of the files
	if (id !== undefined || idCache !== known) return id;
	invalidateIds();
	return find((await ids())[kind]);
}
export async function resolveUser(name: string): Promise<number> {
	const uid = await idOf('users', name);
	if (uid === undefined) throw new AgentError('not_found', `user ${name} not found`);
	return uid;
}
export async function resolveGroup(name: string): Promise<number> {
	const gid = await idOf('groups', name);
	if (gid === undefined) throw new AgentError('not_found', `group ${name} not found`);
	return gid;
}

export const fsError = (e: unknown, path: string): AgentError => {
	const code = (e as NodeJS.ErrnoException).code;
	if (code === 'ENOENT') return new AgentError('not_found', `${path}: not found`);
	if (code === 'EEXIST') return new AgentError('conflict', `${path}: already exists`);
	if (code === 'ENOTEMPTY') return new AgentError('conflict', `${path}: directory not empty`);
	if (code === 'EACCES' || code === 'EPERM')
		return new AgentError('forbidden', `${path}: permission denied`);
	if (code === 'EISDIR') return new AgentError('bad_request', `${path}: is a directory`);
	if (code === 'ENOTDIR') return new AgentError('bad_request', `${path}: not a directory`);
	return new AgentError('exec_failed', `${path}: ${code ?? String(e)}`);
};

async function entry(path: string): Promise<FsEntry> {
	const st = await lstat(path).catch((e) => {
		throw fsError(e, path);
	});
	const { users, groups } = await ids();
	const type = st.isDirectory()
		? 'dir'
		: st.isSymbolicLink()
			? 'symlink'
			: st.isFile()
				? 'file'
				: 'other';
	return {
		name: basename(path) || '/',
		path,
		type,
		size: st.size,
		mode: st.mode & 0o7777,
		uid: st.uid,
		gid: st.gid,
		user: users.get(st.uid) ?? String(st.uid),
		group: groups.get(st.gid) ?? String(st.gid),
		mtime: st.mtime.toISOString(),
		target: type === 'symlink' ? await readlink(path).catch(() => null) : null
	};
}

defineOp('fs.stat', async ({ path }) => {
	const e = await entry(path);
	const st = await lstat(path, { bigint: true }).catch(() => null);
	return st ? { ...e, id: `${st.dev}:${st.ino}` } : e;
});

const LIST_STAT_PARALLEL = 16;

/**
 * The real path of `path`: symbolic links, duplicate slashes and `.` resolved. A path that does not
 * exist (yet) is the real path of its nearest existing parent plus the rest; one that cannot be read
 * at all stays as written (normalized).
 */
export async function realPathOf(path: string): Promise<string> {
	const written = resolve(path);
	const rest: string[] = [];
	let head = written;
	for (;;) {
		try {
			const real = await realpath(head);
			return rest.length ? join(real, ...rest.reverse()) : real;
		} catch (e) {
			const code = (e as NodeJS.ErrnoException).code;
			if ((code !== 'ENOENT' && code !== 'ENOTDIR') || head === '/') return written;
			rest.push(basename(head));
			head = dirname(head);
		}
	}
}

defineOp('fs.realpath', async ({ paths }) => ({
	paths: await mapLimit(paths, LIST_STAT_PARALLEL, realPathOf)
}));

/** Entries read between two looks at whether the caller gave up. */
const CANCEL_EVERY = 4096;

/** One page of a directory (the fs.list op); `sortMax` is FS_SORT_MAX but for the tests. */
export async function listDir(p: OpParams<'fs.list'>, sortMax = FS_SORT_MAX) {
	const { path, hidden, sort = 'name', order = 'asc', offset = 0, limit = FS_LIST_MAX } = p;
	const dir = await opendir(path, { bufferSize: 256 }).catch((e) => {
		throw fsError(e, path);
	});
	// entries kept while the directory may still fit the order; null once it did not
	let kept: Dirent[] | null = [];
	/** Names of the requested page in directory order (a directory past FS_SORT_MAX). */
	const page: string[] = [];
	const onPage = (i: number) => i >= offset && i < offset + limit;
	let total = 0;
	try {
		for await (const d of dir) {
			if (!hidden && d.name.startsWith('.')) continue;
			if (kept) {
				kept.push(d);
				if (kept.length > sortMax) {
					kept.forEach((k, i) => onPage(i) && page.push(k.name));
					kept = null;
				}
			} else if (onPage(total)) page.push(d.name);
			total++;
			if (total % CANCEL_EVERY === 0) throwIfCancelled();
		}
	} catch (e) {
		throw e instanceof AgentError ? e : fsError(e, path);
	}
	if (!kept) {
		const entries = await mapLimit(page, LIST_STAT_PARALLEL, (name) => {
			throwIfCancelled();
			return entry(join(path, name)).catch(() => null);
		});
		return {
			path,
			total,
			sorted: false,
			entries: entries.filter((e): e is FsEntry => e !== null)
		};
	}
	const shown = kept;
	// sorted by name, the type from the directory itself is enough; by size or date every entry
	// is stat'ed, a few at a time, keeping only what the order needs
	const keys =
		sort === 'name'
			? shown.map((d) => ({
					name: d.name,
					type: d.isDirectory() ? 'dir' : 'file',
					size: 0,
					mtime: ''
				}))
			: (
					await mapLimit(shown, LIST_STAT_PARALLEL, async (d) => {
						throwIfCancelled();
						const st = await lstat(join(path, d.name)).catch(() => null);
						return st
							? {
									name: d.name,
									type: st.isDirectory() ? 'dir' : 'file',
									size: st.size,
									mtime: st.mtime.toISOString()
								}
							: null;
					})
				).filter((k) => k !== null);
	const sortedPage = sortEntries(keys, sort, order).slice(offset, offset + limit);
	const entries = await mapLimit(sortedPage, LIST_STAT_PARALLEL, (k) => {
		throwIfCancelled();
		return entry(join(path, k.name)).catch(() => null);
	});
	return {
		path,
		total: keys.length,
		sorted: true,
		entries: entries.filter((e): e is FsEntry => e !== null)
	};
}

defineOp('fs.list', (p) => listDir(p));

export function looksBinary(buf: Buffer): boolean {
	const n = Math.min(buf.length, 8000);
	for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
	return false;
}

/**
 * What a save compares to know the file is still the one that was read: the inode (a save by
 * rename makes a new one), the modification time to the nanosecond and the size. The time alone,
 * in milliseconds, misses a change made in the same millisecond or on a coarse clock.
 */
export const fileVersion = (st: { ino: bigint; mtimeNs: bigint; size: bigint }): string =>
	`${st.ino}:${st.mtimeNs}:${st.size}`;

defineOp('fs.read', async ({ path, maxBytes }) => {
	const st = await stat(path, { bigint: true }).catch((e) => {
		throw fsError(e, path);
	});
	if (!st.isFile()) throw new AgentError('bad_request', `${path}: not a regular file`);
	const fh = await open(path, 'r');
	try {
		const size = Number(st.size);
		const len = Math.min(size, maxBytes);
		const buf = Buffer.alloc(len);
		await fh.read(buf, 0, len, 0);
		const binary = looksBinary(buf);
		return {
			path,
			size,
			mtime: st.mtime.toISOString(),
			version: fileVersion(st),
			content: binary ? buf.toString('base64') : buf.toString('utf8'),
			encoding: binary ? ('base64' as const) : ('utf8' as const),
			truncated: size > len,
			binary
		};
	} finally {
		await fh.close();
	}
});

/** Disks without hard links (FAT, some network ones) and folders, which have none anywhere. */
const NO_LINKS = new Set([
	'EPERM',
	'ENOTSUP',
	'EOPNOTSUPP',
	'ENOSYS',
	'EMLINK',
	'EACCES',
	'EISDIR'
]);
/**
 * Gives `from` the name `to` only if nothing has that name: in one step where the disk can (a second
 * name for the file, then the first one goes; the disk refuses the second name when it is taken).
 * Audit 2026-12-23: the name was looked at first and the file renamed over it later, for an upload
 * minutes or hours later; whatever got that name in between was replaced without the question
 * "overwrite?" ever being asked. Where the disk has no second names, and for a folder, the look
 * comes right before the rename: the gap is one call wide, not as long as the upload.
 */
export async function placeNew(
	from: string,
	to: string,
	says: string = to,
	hooks: { link?: typeof link } = {}
): Promise<void> {
	try {
		await (hooks.link ?? link)(from, to);
	} catch (e) {
		const code = (e as NodeJS.ErrnoException).code ?? '';
		if (code === 'EEXIST') throw new AgentError('conflict', `${says}: already exists`);
		if (!NO_LINKS.has(code)) throw e;
		if (await lstat(to).catch(() => null))
			throw new AgentError('conflict', `${says}: already exists`);
		await rename(from, to);
		return;
	}
	await unlink(from);
}

type WriteOpts = {
	mode?: number;
	createOnly: boolean;
	expectedMtime?: string;
	expectedVersion?: string;
};

/**
 * One write of a path at a time: two saves checked against the same version would otherwise both
 * pass the check and the later one would overwrite the earlier unseen.
 */
const atomicWrite = (path: string, data: Buffer, opts: WriteOpts) =>
	oneAtATime(`fs.write:${resolve(path)}`, () => writeChecked(path, data, opts));

/** Whether the file is still the one read (`expected*`); a file gone since is not. */
function stillAsRead(path: string, now: BigIntStats | null, opts: WriteOpts): void {
	const checked = opts.expectedVersion !== undefined || opts.expectedMtime !== undefined;
	if (!checked) return;
	if (!now) throw new AgentError('conflict', `${path}: deleted on disk since it was read`);
	const changed =
		(opts.expectedVersion !== undefined && fileVersion(now) !== opts.expectedVersion) ||
		(opts.expectedMtime !== undefined && now.mtime.toISOString() !== opts.expectedMtime);
	if (changed) throw new AgentError('conflict', `${path}: changed on disk since it was read`);
}

/**
 * Writes beside the file and renames over it. The version is checked before and once more right
 * before the rename: a change by another program (an editor over SSH) between the two is refused;
 * one in the instant between the last check and the rename cannot be, POSIX has no lock every
 * program honours.
 *
 * The folder is opened once and every step happens in it through that handle; the new file gets its
 * owner through its own handle. Audit 2026-12-23: the steps went by path, and in a folder an app may
 * write to the app could put a link in place of the new file between the write and the chown: root
 * then gave a file of the system to the app's account. `between` is a test's way in at that moment.
 */
export async function writeChecked(
	path: string,
	data: Buffer,
	opts: WriteOpts,
	between?: (tmp: string) => void | Promise<void>
) {
	const name = basename(path);
	const dir = await pinDir(dirname(path)).catch((e) => {
		throw fsError(e, path);
	});
	try {
		const existing = await lstat(held(dir, name), { bigint: true }).catch(() => null);
		if (existing && opts.createOnly) throw new AgentError('conflict', `${path}: already exists`);
		stillAsRead(path, existing, opts);
		if (existing && !existing.isFile())
			throw new AgentError('bad_request', `${path}: not a regular file`);
		const tmp = `.${name}.atc-${randomUUID().slice(0, 8)}.tmp`;
		let made = false;
		try {
			const file = await createIn(
				dir,
				tmp,
				opts.mode ?? (existing ? Number(existing.mode) & 0o7777 : 0o644)
			);
			made = true;
			let ours: BigIntStats;
			try {
				await file.writeFile(data);
				await between?.(join(dirname(path), tmp));
				if (existing) await file.chown(Number(existing.uid), Number(existing.gid));
				// on the disk before it gets the name: a power cut must not leave the name on an
				// empty file (audit 2026-12-23)
				await file.sync();
				ours = await file.stat({ bigint: true });
			} finally {
				await file.close();
			}
			// what is renamed into place is the file just written, not something put under its name
			const named = await lstat(held(dir, tmp), { bigint: true }).catch(() => null);
			if (named?.ino !== ours.ino || named.dev !== ours.dev)
				throw new AgentError(
					'conflict',
					`${path}: the folder was changed while the file was saved`
				);
			stillAsRead(path, await lstat(held(dir, name), { bigint: true }).catch(() => null), opts);
			if (opts.createOnly) await placeNew(held(dir, tmp), held(dir, name), path);
			else await rename(held(dir, tmp), held(dir, name));
			await dir.sync().catch(() => undefined);
		} catch (e) {
			if (made) await rm(held(dir, tmp), { force: true }).catch(() => undefined);
			throw e instanceof AgentError ? e : fsError(e, path);
		}
		const st = await lstat(held(dir, name), { bigint: true });
		return { size: Number(st.size), mtime: st.mtime.toISOString(), version: fileVersion(st) };
	} finally {
		await dir.close();
	}
}

defineOp(
	'fs.write',
	async ({ path, content, encoding, mode, createOnly, expectedMtime, expectedVersion }) => {
		const r = await atomicWrite(path, Buffer.from(content, encoding), {
			mode,
			createOnly,
			expectedMtime,
			expectedVersion
		});
		return { ok: true as const, ...r };
	}
);

defineOp('fs.mkdir', async ({ path, mode }) => {
	await mkdir(path, { recursive: true, mode: mode ?? 0o755 }).catch((e) => {
		throw fsError(e, path);
	});
	return { ok: true as const };
});

defineOp('fs.sync', async ({ paths }) => {
	// one path of each file system
	const disks = new Map<number, string>();
	for (const p of paths)
		// one that is gone (it moved to its place) stands for the folder it was in; any other answer is
		// the disk's: nothing may be called written then (review)
		for (let at = p; ; at = dirname(at)) {
			const st = await stat(at).catch((e: NodeJS.ErrnoException) => {
				if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
				throw fsError(e, at);
			});
			if (!st) continue;
			disks.set(st.dev, at);
			break;
		}
	if (disks.size > 0) await exec('sync', ['-f', '--', ...disks.values()], { timeoutMs: 600_000 });
	return { ok: true as const };
});

defineOp('fs.rename', async ({ from, to, overwrite }) => {
	for (const p of [from, to])
		if (isProtected(p)) throw new AgentError('forbidden', `${p}: protected path`);
	// a rename takes a disk mounted below the folder along: it would be somewhere nobody looks
	const [mounted] = mountsWithin(await mountPoints(), resolve(from));
	if (mounted) throw new AgentError('forbidden', `${mounted}: a disk is mounted here`);
	await (overwrite ? rename(from, to) : placeNew(from, to)).catch((e) => {
		throw e instanceof AgentError ? e : fsError(e, from);
	});
	return { ok: true as const };
});

const PROTECTED = new Set([
	'/',
	'/bin',
	'/boot',
	'/dev',
	'/etc',
	'/lib',
	'/lib64',
	'/proc',
	'/root',
	'/run',
	'/sbin',
	'/sys',
	'/usr',
	'/var',
	'/opt',
	'/home',
	'/opt/atc-server',
	'/etc/atc-server',
	'/var/lib/atc-server'
]);
/** System roots, and the default backup repository with everything in it and above it. */
export function isProtected(path: string): boolean {
	const p = resolve(path);
	return (
		PROTECTED.has(p) ||
		`${p}/`.startsWith(`${DEFAULT_REPO_PATH}/`) ||
		DEFAULT_REPO_PATH.startsWith(`${p}/`)
	);
}

defineOp('fs.delete', async ({ paths, recursive }, ctx) => {
	let deleted = 0;
	const points = await mountPoints();
	for (const p of paths) {
		if (isProtected(p)) throw new AgentError('forbidden', `${p}: protected path`);
		// a recursive delete walks into mounted disks and would empty a remote one
		const [mounted] = mountsWithin(points, resolve(p));
		if (mounted) throw new AgentError('forbidden', `${mounted}: a disk is mounted here`);
		const st = await lstat(p).catch((e) => {
			throw fsError(e, p);
		});
		if (st.isDirectory() && !st.isSymbolicLink() && !recursive) {
			const n = await readdir(p);
			if (n.length) throw new AgentError('conflict', `${p}: directory not empty`);
		}
		// a big folder goes in a worker: millions of small deletes would keep this process and the disk busy
		if (recursive && st.isDirectory() && !st.isSymbolicLink())
			await exec('rm', ['-rf', '--', p], {
				timeoutMs: UNLIMITED_MS,
				worker: true,
				signal: ctx.signal
			});
		else
			await rm(p, { recursive, force: false }).catch((e) => {
				throw fsError(e, p);
			});
		deleted++;
	}
	return { ok: true as const, deleted };
});

/**
 * Runs `change` on what `path` names itself, never on what a link there points at: the entry is
 * opened without following and changed through that handle. Review: root's chmod and chown followed
 * a link an app had put in its own folder (`shared/.ssh -> /usr/bin/sudo`). Returns false for a link.
 */
export async function onItself(
	path: string,
	change: (at: string) => Promise<void>
): Promise<boolean> {
	const entry = await open(path, O_PATH | fsConstants.O_NOFOLLOW).catch((e) => {
		throw fsError(e, path);
	});
	try {
		if ((await entry.stat()).isSymbolicLink()) return false;
		await change(`/proc/self/fd/${entry.fd}`).catch((e) => {
			throw fsError(e, path);
		});
		return true;
	} finally {
		await entry.close();
	}
}
const isLink = async (path: string): Promise<boolean> =>
	(
		await lstat(path).catch((e) => {
			throw fsError(e, path);
		})
	).isSymbolicLink();

const linkHasNoMode = (path: string) =>
	new AgentError('bad_request', `${path} is a link: it has no mode of its own`);

defineOp('fs.chmod', async ({ path, mode, recursive }, ctx) => {
	if (recursive) {
		if (await isLink(path)) throw linkHasNoMode(path);
		// a whole tree is heavy work: as a worker, like the copies
		await runInWorker('fs.chmodTree', { path, mode }, ctx);
	} else if (!(await onItself(path, (at) => chmod(at, mode)))) throw linkHasNoMode(path);
	return { ok: true as const };
});

/**
 * The recursive half of `fs.chmod`, run as a worker process (worker-process.ts). Audit 2026-12-23:
 * `chmod -R` looked at an entry and changed it by name in two steps, and at the top the link check
 * and the command were two steps too: in a folder an app may write to, a link put in between took
 * root's chmod to a file of the system.
 */
defineOp('fs.chmodTree', async ({ path, mode }, ctx) => {
	const r = await chmodTree(path, mode, ctx.signal).catch((e) => {
		throw e instanceof AgentError ? e : fsError(e, path);
	});
	if (r === false) throw linkHasNoMode(path);
	if (r.failed > 0)
		throw new AgentError(
			'exec_failed',
			`${r.failed} of ${r.changed + r.failed} entries kept their mode: ${r.firstError}`
		);
	return { ok: true as const, changed: r.changed };
});

defineOp('fs.chown', async ({ path, user, group, recursive }) => {
	const uid = await resolveUser(user);
	const gid = group ? await resolveGroup(group) : -1;
	// a link gets the owner itself; what it points at is not this entry
	const link = () =>
		lchown(path, uid, gid).catch((e) => {
			throw fsError(e, path);
		});
	if (recursive) {
		if (await isLink(path)) await link();
		else
			await exec('chown', ['-R', '-P', group ? `${uid}:${gid}` : String(uid), '--', path], {
				timeoutMs: UNLIMITED_MS,
				worker: true
			});
	} else if (!(await onItself(path, (at) => chown(at, uid, gid)))) await link();
	return { ok: true as const };
});

/** Links below `root` whose end is outside it or under one of the hidden names; the first twenty. */
export async function strayLinks(
	root: string,
	site: boolean
): Promise<{ path: string; target: string }[]> {
	const base = await realpath(root);
	const out: { path: string; target: string }[] = [];
	const open = [base];
	for (let dir = open.pop(); dir !== undefined && out.length < 20; dir = open.pop()) {
		throwIfCancelled();
		for (const e of await readdir(dir, { withFileTypes: true })) {
			const path = join(dir, e.name);
			if (e.isDirectory()) open.push(path);
			if (!e.isSymbolicLink()) continue;
			const target = await readlink(path);
			// a link to nothing is judged by where it points: the file may appear later
			const end = relative(base, await realpath(path).catch(() => resolve(dir, target)));
			if (end.split(sep)[0] === '..' || (site && hiddenInSite(end.split(sep).join('/'))))
				out.push({ path: relative(base, path), target });
			if (out.length >= 20) break;
		}
	}
	return out;
}

defineOp('fs.strayLinks', async ({ path, site }) => ({
	links: await strayLinks(path, site).catch((e) => {
		throw fsError(e, path);
	})
}));

const CHUNK = 256 * 1024;
/** What may wait on the way to the panel before the file is read on: a few chunks. */
const DOWNLOAD_BACKLOG = 4 * 1024 * 1024;

defineOp('fs.download', async ({ path, offset, length }, ctx: OpContext) => {
	const st = await stat(path).catch((e) => {
		throw fsError(e, path);
	});
	if (!st.isFile()) throw new AgentError('bad_request', `${path}: not a regular file`);
	const hash = createHash('sha256');
	let sent = 0;
	if (offset < st.size) {
		const range =
			length === undefined ? { start: offset } : { start: offset, end: offset + length - 1 };
		for await (const chunk of createReadStream(path, { ...range, highWaterMark: CHUNK })) {
			if (ctx.signal.aborted) throw new AgentError('internal', 'download cancelled');
			const buf = chunk as Buffer;
			hash.update(buf);
			sent += buf.length;
			ctx.emit('log', { chunk: buf.toString('base64') });
			// the disk is faster than the connection: wait for it instead of piling chunks up here
			if (ctx.backlog && ctx.onDrain && ctx.backlog() > DOWNLOAD_BACKLOG)
				await new Promise<void>((go) => ctx.onDrain!(go));
		}
	}
	return { size: sent, sha256: hash.digest('hex'), total: st.size };
});

// ---- uploads: chunks arrive as separate requests, so the state lives here -----------------------
type Upload = {
	id: string;
	path: string;
	tmp: string;
	size: number;
	received: number;
	stream: WriteStream;
	mode?: number;
	/** Whether the one who uploads agreed to replace what has the name. */
	overwrite: boolean;
	/** The room promised to it: what has not arrived yet. */
	hold: Hold;
	/**
	 * The disks it fills: its folder's, and for a remote disk the one where files wait until they
	 * are uploaded (review 2026-12-25: a slow link let an upload fill the system disk).
	 */
	fills: string[];
	/** When its last piece came. */
	at: number;
	/** When its disk was looked at last. */
	looked: number;
};
const uploads = new Map<string, Upload>();
/** Nobody sends any more: the browser went away with the panel. A slow one sends every few seconds. */
export const UPLOAD_IDLE_MS = 30 * 60_000;
const UPLOAD_NAME = /^\..+\.atc-upload-[0-9a-f]{8}$/;
/**
 * One file for each upload that runs: this agent's memory is all that knows of its unfinished file,
 * and an agent that ends leaves that where it is. Root's own folder.
 */
const uploadNotes = () => process.env.ATC_UPLOAD_NOTES ?? '/var/cache/atc-server/uploads';

async function letGo(u: Upload): Promise<void> {
	uploads.delete(u.id);
	u.hold.end();
	await new Promise<void>((done) => {
		if (u.stream.closed) return done();
		u.stream.once('close', () => done());
		u.stream.destroy();
	});
	await rm(u.tmp, { force: true }).catch(() => undefined);
	// what could not be removed now is tried again later: its note stays
	await settle(u.id).catch(() => false);
}
export async function dropIdleUploads(now = Date.now()): Promise<void> {
	for (const u of [...uploads.values()]) if (now - u.at > UPLOAD_IDLE_MS) await letGo(u);
}
setInterval(() => void dropIdleUploads(), 60_000).unref();

type Note = { tmp: string; ino: number; fs?: FileSystem };
/**
 * Removes the unfinished file a note tells of. `later`: nobody can say yet. A disk that is not mounted
 * shows an empty folder in its place, so "not there" counts only on the file system it was made on.
 */
async function removeLeft({ tmp, ino, fs }: Note): Promise<'removed' | 'gone' | 'later'> {
	const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';
	const dir = dirname(tmp);
	const here = await fileSystemAt(dir);
	if (fs && !sameFileSystem(fs, here)) return 'later';
	try {
		// asked first: a disk that does not answer is not touched
		if (!(await askDisk(dir, true))) return 'later';
		const st = await lstat(tmp);
		// only the very file that was made here; some network disks number their files anew each time
		const network = fs && isNetwork(fs);
		if (!st.isFile() || (!network && st.ino !== ino)) return 'gone';
		await rm(tmp);
		return 'removed';
	} catch (e) {
		// (it may have been unmounted since)
		if (!missing(e)) return 'later';
		return !fs || sameFileSystem(fs, await fileSystemAt(dir)) ? 'gone' : 'later';
	}
}
/** One note of an upload that is over: it goes once its file is known to be gone. */
async function settle(id: string): Promise<boolean> {
	const note = join(uploadNotes(), id);
	const text = await readFile(note, 'utf8');
	let left: Note | null = null;
	try {
		left = JSON.parse(text) as Note;
	} catch {
		/* cut off while it was written: it names nothing */
	}
	const r = left?.tmp && UPLOAD_NAME.test(basename(left.tmp)) ? await removeLeft(left) : 'gone';
	if (r !== 'later') await rm(note, { force: true });
	return r === 'removed';
}
/** Unfinished files of uploads an earlier agent was receiving, or that could not be removed before. */
export async function sweepUploads(): Promise<number> {
	let swept = 0;
	for (const id of await readdir(uploadNotes()).catch(() => [] as string[]))
		if (!uploads.has(id) && (await settle(id).catch(() => false))) swept++;
	return swept;
}
setInterval(() => void sweepUploads(), 10 * 60_000).unref();

defineOp('fs.uploadBegin', async ({ path, size, mode, overwrite }) => {
	if (!overwrite && (await lstat(path).catch(() => null)))
		throw new AgentError('conflict', `${path}: already exists`);
	const dir = dirname(path);
	const dst = await stat(dir).catch((e) => {
		throw fsError(e, dir);
	});
	if (!dst.isDirectory()) throw new AgentError('bad_request', `${dir}: not a directory`);
	// a link may lead to a remote disk
	const caches = await uploadCaches([dir, await realpath(dir).catch(() => dir)]);
	const waits = await cachesShort(caches);
	if (waits) throw waits;
	const hold = await holds.ask([dir], size);
	if (isShort(hold)) throw noSpace(hold);
	const id = randomUUID();
	const tmp = join(dir, `.${basename(path)}.atc-upload-${id.slice(0, 8)}`);
	const stream = createWriteStream(tmp, { flags: 'wx', mode: mode ?? 0o644 });
	try {
		await new Promise<void>((res, rej) => stream.once('open', () => res()).once('error', rej));
	} catch (e) {
		hold.end();
		throw fsError(e, tmp);
	}
	// a write that fails is told to the piece that wrote
	stream.on('error', () => undefined);
	const u = {
		id,
		path,
		tmp,
		size,
		received: 0,
		stream,
		mode,
		overwrite: overwrite === true,
		hold,
		fills: [dir, ...caches],
		at: Date.now(),
		looked: 0
	};
	uploads.set(id, u);
	try {
		await mkdir(uploadNotes(), { recursive: true, mode: 0o700 });
		const { ino } = await lstat(tmp);
		// without links on the way: they may lead elsewhere by then
		const real = await realpath(dir);
		const note: Note = {
			tmp: join(real, basename(tmp)),
			ino,
			fs: (await fileSystemAt(real)) ?? undefined
		};
		await writeFile(join(uploadNotes(), id), JSON.stringify(note), { mode: 0o600 });
	} catch (err) {
		log.warn({ err }, 'upload not noted: its file stays if the agent ends meanwhile');
	}
	return { uploadId: id };
});

defineOp('fs.uploadChunk', async ({ uploadId, data }) => {
	const u = uploads.get(uploadId);
	if (!u) throw new AgentError('not_found', 'upload not found');
	const buf = Buffer.from(data, 'base64');
	if (u.received + buf.length > u.size)
		throw new AgentError('bad_request', 'upload exceeds declared size');
	u.at = Date.now();
	// others write too: the room it was given may be gone by now
	if (u.at - u.looked >= LOOK_MS) {
		u.looked = u.at;
		const full = await belowFloor(u.fills);
		if (full) {
			await letGo(u);
			throw full;
		}
	}
	try {
		await new Promise<void>((res, rej) => u.stream.write(buf, (e) => (e ? rej(e) : res())));
	} catch (e) {
		await letGo(u);
		throw (await belowFloor(u.fills)) ?? fsError(e, u.path);
	}
	u.received += buf.length;
	u.hold.left(u.size - u.received);
	return { received: u.received };
});

defineOp('fs.uploadEnd', async ({ uploadId, abort }) => {
	const u = uploads.get(uploadId);
	if (!u) throw new AgentError('not_found', 'upload not found');
	if (abort || u.received !== u.size) {
		await letGo(u);
		if (abort) return { ok: true as const, size: 0 };
		throw new AgentError('bad_request', `upload incomplete: ${u.received} of ${u.size} bytes`);
	}
	try {
		await new Promise<void>((res, rej) => u.stream.end((e?: Error | null) => (e ? rej(e) : res())));
		// asked again now, not when the upload began: the name may have been taken meanwhile
		if (u.overwrite) await rename(u.tmp, u.path);
		else await placeNew(u.tmp, u.path);
	} catch (e) {
		await letGo(u);
		throw e instanceof AgentError ? e : fsError(e, u.path);
	}
	uploads.delete(uploadId);
	u.hold.end();
	await rm(join(uploadNotes(), uploadId), { force: true }).catch(() => undefined);
	return { ok: true as const, size: u.received };
});

defineOp('fs.du', async ({ path, files, onDisk }) => {
	// a path that is not there is that, not a folder of 0 bytes
	if (!(await lstat(path).catch(() => null)))
		throw new AgentError('not_found', `${path}: no such file or folder`);
	const r = await exec('du', [...(onDisk ? ['-sx', '-B1'] : ['-sb']), '--', path], {
		timeoutMs: 600_000,
		worker: true,
		okCodes: [0, 1]
	});
	const size = duSize(r, path);
	if (files === false) return { ...size, files: 0 };
	const f = await exec('find', [path, '-type', 'f', '-printf', '.'], {
		timeoutMs: 600_000,
		worker: true,
		maxOutputBytes: 64 * 1024 * 1024,
		okCodes: [0, 1]
	});
	const incomplete = size.incomplete === true || f.code !== 0;
	return { bytes: size.bytes, files: f.stdout.length, ...(incomplete ? { incomplete } : {}) };
});

/**
 * What `du` measured. It ends with 1 when it could not read a part of the tree (a folder it may
 * not open, a file that went while it counted): the figure is then what it did read, and is marked
 * so. No figure at all is an error; it used to be "0 bytes" (audit 2026-12-23).
 */
export function duSize(
	r: { code: number; stdout: string; stderr: string },
	path: string
): { bytes: number; incomplete?: true } {
	const first = r.stdout.split('\t')[0] ?? '';
	if (!/^\d+$/.test(first.trim()))
		throw new AgentError(
			'exec_failed',
			`${path}: its size could not be measured: ${r.stderr.trim().split('\n').pop() || `du exited with ${r.code}`}`
		);
	return { bytes: Number(first), ...(r.code !== 0 ? { incomplete: true as const } : {}) };
}

/**
 * find over `root`: the kernel's own trees (endless, and every read of them costs) and module
 * folders are left out. Each match is `<type> <path>` and every other entry looked at `.`, each
 * ended by a NUL, which no file name holds (a line break it may). Its complaints (folders it may
 * not read) go nowhere.
 */
export const searchCommand = (root: string, pattern: string) => ({
	cmd: 'sh',
	args: [
		'-c',
		'exec find "$@"',
		'search',
		root,
		...['(', '-path', '/proc', '-o', '-path', '/sys', '-o', '-path', '/dev', '-o', '-path', '/run'],
		...['-o', '-name', 'node_modules', ')', '-prune', '-o'],
		...['-iname', pattern, '-printf', '%y %p\\0', '-o', '-printf', '.\\0']
	]
});
/** Entries one search looks at, at most: about a well-filled server's system and sites. */
export const SEARCH_SCAN_MAX = 250_000;
const SEARCH_TIMEOUT_MS = 120_000;
/** Searches walking the disk at once; more wait for their turn. */
const SEARCHES_AT_ONCE = 2;
/** Searches waiting for their turn, at most; one more is told the server is busy. */
export const SEARCH_WAIT_MAX = 8;
const SEARCH_TYPES: Record<string, 'file' | 'dir' | 'symlink'> = {
	f: 'file',
	d: 'dir',
	l: 'symlink'
};
type SearchMatch = { path: string; type: 'file' | 'dir' | 'symlink' | 'other' };

/**
 * Takes the records of searchCommand one by one; `take` says false once it has enough: one match
 * past the limit, or the most entries one search looks at. The folder itself is not a match.
 */
export function searchCollector(root: string, limit: number, most = SEARCH_SCAN_MAX) {
	const matches: SearchMatch[] = [];
	let seen = 0;
	let truncated = false;
	return {
		take(record: string): boolean {
			if (++seen > most) return !(truncated = true);
			if (record === '.' || record.length <= 2) return true;
			const path = record.slice(2);
			if (path === root) return true;
			if (matches.length >= limit) return !(truncated = true);
			matches.push({ path, type: SEARCH_TYPES[record.charAt(0)] ?? 'other' });
			return true;
		},
		/** The walk ended before its end (out of time): what was found is not all. */
		cut: () => void (truncated = true),
		result: () => ({ matches, truncated })
	};
}

let searching = 0;
const searchQueue: (() => void)[] = [];
/**
 * Runs a search when fewer than SEARCHES_AT_ONCE walk the disk. At most SEARCH_WAIT_MAX wait; one
 * whose caller gives up while it waits leaves the queue.
 */
export async function searchTurn<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
	if (searching >= SEARCHES_AT_ONCE) {
		if (searchQueue.length >= SEARCH_WAIT_MAX)
			throw new AgentError('busy', 'too many file searches are waiting');
		signal.throwIfAborted();
		await new Promise<void>((go, no) => {
			const turn = () => {
				signal.removeEventListener('abort', leave);
				go();
			};
			const leave = () => {
				const i = searchQueue.indexOf(turn);
				if (i >= 0) searchQueue.splice(i, 1);
				no(new AgentError('cancelled', 'the search was given up while it waited'));
			};
			searchQueue.push(turn);
			signal.addEventListener('abort', leave, { once: true });
		});
	} else searching++;
	try {
		return await work();
	} finally {
		// the turn goes straight to the next one waiting: the count stays
		const next = searchQueue.shift();
		if (next) next();
		else searching--;
	}
}

defineOp('fs.search', ({ path, query, limit }, ctx) =>
	searchTurn(ctx.signal, async () => {
		const pattern = `*${query.replace(/[*?[\]\\]/g, '\\$&')}*`;
		const found = searchCollector(path, limit);
		const { cmd, args } = searchCommand(path, pattern);
		const started = Date.now();
		// review: find's complaints (a folder it may not read) went in with the records and came out
		// as matches; they are counted apart, with an exit code that says the walk did not end well
		let complaints = 0;
		const code = await execLines(cmd, args, {
			timeoutMs: SEARCH_TIMEOUT_MS,
			signal: ctx.signal,
			worker: {},
			separator: '\0',
			onLine: (record) => found.take(record),
			onError: () => void complaints++
		});
		ctx.signal.throwIfAborted();
		if (Date.now() - started >= SEARCH_TIMEOUT_MS) found.cut();
		const result = found.result();
		// a walk ended here (enough found, out of time) has an exit code of its own
		return { ...result, incomplete: complaints > 0 || (code !== 0 && !result.truncated) };
	})
);
