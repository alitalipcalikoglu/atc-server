// File operations as root. Paths are absolute and normalized by the schema; symlinks are reported, not followed
// for listing. Writes are atomic (temp + rename). Archives are extracted with zip-slip checks and an expansion cap.
import { createHash } from 'node:crypto';
import { constants as fsConstants, createReadStream, type Dirent } from 'node:fs';
import {
	access,
	chmod,
	chown,
	lchown,
	lstat,
	mkdir,
	open,
	opendir,
	readdir,
	readlink,
	realpath,
	rename,
	rm,
	rmdir,
	stat
} from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import {
	FS_LIST_MAX,
	FS_SORT_MAX,
	type FsEntry,
	type OpParams
} from '../../../src/lib/shared/agent/ops.ts';
import { AgentError, UNLIMITED_MS } from '../../../src/lib/shared/agent/protocol.ts';
import { sortEntries } from '../../../src/lib/shared/fs-sort.ts';
import { mapLimit } from '../../../src/lib/shared/limit.ts';
import { hiddenInSite } from '../../../src/lib/shared/site-hidden.ts';
import { ids, resolveGroup, resolveUser } from '../account-ids.ts';
import { throwIfCancelled } from '../cancel.ts';
import { exec } from '../exec.ts';
import { fsError } from '../fs-error.ts';
import { chmodTree, O_PATH } from '../pinned.ts';
import { assertMayGo, entryAt, isProtected, realPathOf } from '../protected-paths.ts';
import { runInWorker } from '../worker-process.ts';
import { fileVersion, placeNew } from './fs-write.ts';
import { defineOp, type OpContext } from './registry.ts';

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
		// the disk's: nothing may be called written then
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
	if (isProtected(await entryAt(to))) throw new AgentError('forbidden', `${to}: protected path`);
	// a rename takes a disk mounted below the folder along: it would be somewhere nobody looks
	await assertMayGo(from);
	await (overwrite ? rename(from, to) : placeNew(from, to)).catch((e) => {
		throw e instanceof AgentError ? e : fsError(e, from);
	});
	return { ok: true as const };
});

/** What can be known before anything goes: a refusal of the third had deleted two already. */
async function lookBeforeDelete(paths: string[], recursive: boolean) {
	for (const p of paths) await assertMayGo(p);
	const found: { path: string; folder: boolean }[] = [];
	const left: NotDeleted[] = [];
	for (const path of paths) {
		const st = await lstat(path).catch((e: NodeJS.ErrnoException) => {
			// one that is not there keeps none of the others
			if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw fsError(e, path);
			left.push({ path, error: fsError(e, path) });
			return null;
		});
		if (!st) continue;
		const folder = st.isDirectory();
		if (folder && !recursive && (await readdir(path)).length)
			throw new AgentError('conflict', `${path}: directory not empty`);
		// (root may write everywhere but on a disk that is read-only)
		await access(dirname(path), fsConstants.W_OK).catch((e) => {
			throw fsError(e, path);
		});
		found.push({ path, folder });
	}
	return { found, left };
}

type NotDeleted = { path: string; error: AgentError };
/** How many names of each kind an error carries. */
const NAMED = 100;

/** Some are gone and some are not: both are said. One path alone fails as it failed. */
function partlyDeleted(deleted: string[], left: NotDeleted[]): AgentError {
	const first = left.find((l) => l.error.code !== 'not_found') ?? left[0]!;
	if (deleted.length + left.length === 1) return first.error;
	const why = left.slice(0, NAMED).map((l) => ({ path: l.path, why: l.error.message }));
	return new AgentError(
		first.error.code,
		`${deleted.length} deleted, ${left.length} not: ${why.map((l) => l.why).join('; ')}`,
		{
			partly: {
				deleted: deleted.slice(0, NAMED),
				left: why,
				counts: { deleted: deleted.length, left: left.length }
			}
		}
	);
}

defineOp('fs.delete', async ({ paths, recursive }, ctx) => {
	const { found, left } = await lookBeforeDelete(paths, recursive);
	const deleted: string[] = [];
	for (const { path, folder } of found)
		try {
			throwIfCancelled();
			// a big folder goes in a worker: millions of small deletes would keep this process and the disk busy
			if (recursive && folder)
				await exec('rm', ['-rf', '--', path], {
					timeoutMs: UNLIMITED_MS,
					worker: true,
					signal: ctx.signal
				});
			else if (folder) await rmdir(path);
			else await rm(path);
			deleted.push(path);
		} catch (e) {
			left.push({ path, error: e instanceof AgentError ? e : fsError(e, path) });
		}
	if (left.length) throw partlyDeleted(deleted, left);
	return { ok: true as const, deleted: deleted.length };
});

/**
 * Runs `change` on what `path` names itself, never on what a link there points at: the entry is
 * opened without following and changed through that handle. Before: root's chmod and chown followed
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
			if (ctx.signal.aborted) throw new AgentError('cancelled', 'download cancelled');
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
