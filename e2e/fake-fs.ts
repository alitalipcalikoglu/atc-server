// TEST ONLY: an in-memory file tree behind the fs.* ops of the fake agent. It mirrors the real
// agent's semantics where the file manager depends on them: createOnly / expectedMtime / expectedVersion conflicts,
// refuse-to-overwrite renames and copies, non-recursive deletes of full folders, chunked uploads.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR } from './auth.ts';
import { sortEntries, type SortKey, type SortOrder } from '../src/lib/shared/fs-sort.ts';

type Node = {
	type: 'file' | 'dir';
	data: Buffer;
	mode: number;
	user: string;
	group: string;
	mtime: number;
	/** Stands for the inode: a node is a new one after each write, as after the agent's rename. */
	ino: number;
	/** Bytes it is said to take, for one too large to keep in memory. */
	bytes?: number;
};

export class FsFail extends Error {
	constructor(
		public readonly code:
			| 'not_found'
			| 'conflict'
			| 'bad_request'
			| 'unknown_op'
			| 'forbidden'
			| 'unavailable'
			| 'exec_failed',
		message: string
	) {
		super(message);
	}
}

const PANEL_COPY = join(DATA_DIR, 'backup/panel.db');

let clock = Date.now();
const tick = () => ++clock; // strictly increasing, so two writes never share an mtime
const tree = new Map<string, Node>();
/** `current` of each app, by its path: only `fs.realpath` follows them. */
const links = new Map<string, string>();
const sizeOfNode = (n: Node): number => n.bytes ?? n.data.length;
let inodes = 0;
/** The agent's `inode:mtime in ns:size` (agent/src/ops/fs-write.ts fileVersion). */
const nodeVersion = (n: Node): string =>
	`${n.ino}:${BigInt(n.mtime) * 1_000_000n}:${n.data.length}`;
const uploads = new Map<string, { path: string; chunks: Buffer[]; mode: number }>();
let uploadCounter = 0;

const dirNode = (): Node => ({
	type: 'dir',
	data: Buffer.alloc(0),
	mode: 0o755,
	user: 'root',
	group: 'root',
	mtime: tick(),
	ino: ++inodes
});
const fileNode = (data: Buffer, mode = 0o644): Node => ({
	type: 'file',
	data,
	mode,
	user: 'root',
	group: 'root',
	mtime: tick(),
	ino: ++inodes
});
const parentOf = (p: string): string =>
	p.lastIndexOf('/') <= 0 ? '/' : p.slice(0, p.lastIndexOf('/'));
const nameOf = (p: string): string => (p === '/' ? '/' : p.slice(p.lastIndexOf('/') + 1));
const under = (root: string, p: string): boolean =>
	p === root || p.startsWith(root === '/' ? '/' : `${root}/`);

function mkdirs(path: string): void {
	const fresh: string[] = [];
	for (let p = path; ; p = parentOf(p)) {
		const n = tree.get(p);
		if (n && n.type !== 'dir') throw new FsFail('bad_request', `${p}: not a directory`);
		if (!n) fresh.push(p);
		if (p === '/') break;
	}
	// only once none on the way is refused: a folder was left below the file that refused it
	for (const p of fresh) tree.set(p, dirNode());
}

function seed(): void {
	tree.clear();
	for (const d of ['/', '/srv', '/etc', '/root', '/home']) tree.set(d, dirNode());
	tree.set('/etc/hosts', fileNode(Buffer.from('127.0.0.1 localhost\n')));
	tree.set('/srv/readme.txt', fileNode(Buffer.from('seed file\n')));
	// one private playground per Playwright project: both projects share this tree
	for (const project of ['desktop', 'phone']) {
		const base = `/srv/e2e-${project}`;
		tree.set(base, dirNode());
		tree.set(`${base}/docs`, dirNode());
		tree.set(`${base}/alpha.txt`, fileNode(Buffer.from('a')));
		tree.set(`${base}/zeta.txt`, fileNode(Buffer.from('zzzzzzzzzz')));
		tree.set(`${base}/.secret`, fileNode(Buffer.from('hidden\n'), 0o600));
	}
}
seed();

const need = (p: string): Node => {
	const n = tree.get(p);
	if (!n) throw new FsFail('not_found', `${p}: not found`);
	return n;
};

function entry(path: string) {
	const n = need(path);
	return {
		name: nameOf(path),
		path,
		type: n.type,
		size: n.type === 'dir' ? 4096 : n.data.length,
		mode: n.mode,
		uid: 0,
		gid: 0,
		user: n.user,
		group: n.group,
		mtime: new Date(n.mtime).toISOString(),
		target: null
	};
}

const looksBinary = (b: Buffer): boolean => b.includes(0);
type Emit = (event: 'log' | 'progress', data: unknown) => void;
type P = Record<string, unknown>;
const str = (v: unknown): string =>
	typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';

/** What a step of a job leaves behind, for the stand-in that runs the jobs. */
export const leave = {
	link: (path: string, to: string): void => void links.set(path, to),
	renameLink(from: string, to: string): void {
		const target = links.get(from);
		if (target) links.set(to, target);
		links.delete(from);
	},
	dir: mkdirs,
	file(path: string, content: string, bytes?: number): void {
		mkdirs(parentOf(path));
		tree.set(path, { ...fileNode(Buffer.from(content)), ...(bytes ? { bytes } : {}) });
	},
	nothing(path: string): void {
		for (const k of [...tree.keys()]) if (under(path, k)) tree.delete(k);
	}
};

export function handleFs(op: string, p: P, emit: Emit): unknown {
	switch (op) {
		case 'fs.list': {
			const path = str(p.path);
			if (need(path).type !== 'dir') throw new FsFail('bad_request', `${path}: not a directory`);
			const all = sortEntries(
				[...tree.keys()]
					.filter((k) => k !== '/' && parentOf(k) === path)
					.map(entry)
					.filter((e) => p.hidden !== false || !e.name.startsWith('.')),
				(p.sort as SortKey | undefined) ?? 'name',
				(p.order as SortOrder | undefined) ?? 'asc'
			);
			const offset = typeof p.offset === 'number' ? p.offset : 0;
			const limit = typeof p.limit === 'number' ? p.limit : 2000;
			return { path, total: all.length, entries: all.slice(offset, offset + limit) };
		}
		case 'fs.stat':
			return entry(str(p.path));
		case 'fs.realpath':
			return {
				paths: (p.paths as string[]).map((x) => {
					const path = x.replace(/\/{2,}/g, '/');
					return links.get(path) ?? path;
				})
			};
		case 'fs.hashes':
			return {
				hashes: (p.paths as string[]).map((path) => {
					const n = tree.get(path);
					return n?.type === 'file' ? createHash('sha256').update(n.data).digest('hex') : null;
				})
			};
		case 'fs.read': {
			const path = str(p.path);
			const n = need(path);
			if (n.type !== 'file') throw new FsFail('bad_request', `${path}: not a regular file`);
			const max = Number(p.maxBytes ?? 2 * 1024 * 1024);
			const buf = n.data.subarray(0, max);
			const binary = looksBinary(buf);
			return {
				path,
				size: n.data.length,
				mtime: new Date(n.mtime).toISOString(),
				version: nodeVersion(n),
				content: buf.toString(binary ? 'base64' : 'utf8'),
				encoding: binary ? 'base64' : 'utf8',
				truncated: n.data.length > buf.length,
				binary
			};
		}
		case 'fs.write': {
			const path = str(p.path);
			const existing = tree.get(path);
			if (existing && p.createOnly) throw new FsFail('conflict', `${path}: already exists`);
			if (existing && p.expectedMtime && new Date(existing.mtime).toISOString() !== p.expectedMtime)
				throw new FsFail('conflict', `${path}: changed on disk since it was read`);
			if (existing && p.expectedVersion && nodeVersion(existing) !== p.expectedVersion)
				throw new FsFail('conflict', `${path}: changed on disk since it was read`);
			if (existing && existing.type !== 'file')
				throw new FsFail('bad_request', `${path}: not a regular file`);
			if (!tree.has(parentOf(path))) throw new FsFail('not_found', `${parentOf(path)}: not found`);
			const data = Buffer.from(str(p.content), p.encoding === 'base64' ? 'base64' : 'utf8');
			const node = fileNode(data, existing?.mode ?? 0o644);
			tree.set(path, node);
			return {
				ok: true,
				size: data.length,
				mtime: new Date(node.mtime).toISOString(),
				version: nodeVersion(node)
			};
		}
		// its files are in memory only: nothing to write out
		case 'fs.sync':
			return { ok: true };
		case 'fs.mkdir':
			mkdirs(str(p.path));
			return { ok: true };
		case 'fs.transfer':
		case 'fs.rename': {
			const from = str(p.from);
			const to = str(p.to);
			// the panel opens this one itself: a file on the disk, as the last backup took it
			if (op === 'fs.transfer' && from.endsWith(PANEL_COPY) && !tree.has(from)) {
				if (!existsSync(PANEL_COPY)) throw new FsFail('not_found', `${from}: not found`);
				copyFileSync(PANEL_COPY, to);
				return { ok: true, bytes: statSync(to).size, files: 1 };
			}
			need(from);
			if (!p.overwrite && tree.has(to)) throw new FsFail('conflict', `${to}: already exists`);
			if (!tree.has(parentOf(to))) throw new FsFail('not_found', `${parentOf(to)}: not found`);
			for (const k of [...tree.keys()].filter((k) => under(from, k))) {
				const n = tree.get(k)!;
				const copy = op === 'fs.transfer' && !p.move;
				tree.set(
					to + k.slice(from.length),
					copy ? { ...n, data: Buffer.from(n.data), mtime: tick() } : n
				);
				if (!copy) tree.delete(k);
			}
			return op === 'fs.transfer' ? { ok: true, bytes: 0, files: 1 } : { ok: true };
		}
		case 'fs.delete': {
			// as the agent: refusals come before anything goes, one that is not there keeps no other
			const paths = p.paths as string[];
			const there = paths.filter((path) => tree.has(path));
			for (const path of there)
				if (!p.recursive && [...tree.keys()].some((k) => k !== path && under(path, k)))
					throw new FsFail('conflict', `${path}: directory not empty`);
			for (const path of there) {
				const kids = [...tree.keys()].filter((k) => k !== path && under(path, k));
				for (const k of [path, ...kids]) tree.delete(k);
			}
			for (const path of paths) if (!there.includes(path)) need(path);
			return { ok: true, deleted: there.length };
		}
		case 'fs.chmod':
		case 'fs.chown': {
			const path = str(p.path);
			// a file the stand-ins wrote on the disk for the panel, which owns it already
			if (under(DATA_DIR, path) && existsSync(path)) return { ok: true };
			need(path);
			for (const k of [...tree.keys()].filter((k) => (p.recursive ? under(path, k) : k === path))) {
				const n = tree.get(k)!;
				if (op === 'fs.chmod') n.mode = Number(p.mode);
				else {
					n.user = str(p.user);
					if (p.group) n.group = str(p.group);
				}
			}
			return { ok: true };
		}
		case 'fs.download': {
			const n = need(str(p.path));
			if (n.type !== 'file') throw new FsFail('bad_request', 'not a regular file');
			const from = Number(p.offset ?? 0);
			const part = n.data.subarray(
				from,
				p.length === undefined ? undefined : from + Number(p.length)
			);
			for (let i = 0; i < part.length; i += 256 * 1024)
				emit('log', { chunk: part.subarray(i, i + 256 * 1024).toString('base64') });
			return {
				size: part.length,
				sha256: createHash('sha256').update(part).digest('hex'),
				total: n.data.length
			};
		}
		case 'fs.uploadBegin': {
			const path = str(p.path);
			if (tree.has(path) && !p.overwrite) throw new FsFail('conflict', `${path}: already exists`);
			if (!tree.has(parentOf(path))) throw new FsFail('not_found', `${parentOf(path)}: not found`);
			const uploadId = `up-${++uploadCounter}`;
			uploads.set(uploadId, { path, chunks: [], mode: Number(p.mode ?? 0o644) });
			return { uploadId };
		}
		case 'fs.uploadChunk': {
			const u = uploads.get(str(p.uploadId));
			if (!u) throw new FsFail('not_found', 'no such upload');
			const buf = Buffer.from(str(p.data), 'base64');
			u.chunks.push(buf);
			return { received: buf.length };
		}
		case 'fs.uploadEnd': {
			const id = str(p.uploadId);
			const u = uploads.get(id);
			if (!u) throw new FsFail('not_found', 'no such upload');
			uploads.delete(id);
			if (p.abort) return { ok: true, size: 0 };
			const data = Buffer.concat(u.chunks);
			tree.set(u.path, fileNode(data, u.mode));
			return { ok: true, size: data.length };
		}
		case 'fs.extract': {
			const archive = str(p.archive);
			const dest = str(p.dest);
			need(archive);
			emit('log', { line: `fake: reading ${archive}` });
			mkdirs(dest);
			tree.set(
				`${dest === '/' ? '' : dest}/extracted.txt`,
				fileNode(Buffer.from('from archive\n'))
			);
			emit('progress', { entries: 1, total: 1 });
			emit('log', { line: `fake: extracted 1 entry into ${dest}` });
			return { ok: true, entries: 1, bytes: 13 };
		}
		case 'fs.compress': {
			const archive = str(p.archive);
			const paths = p.paths as string[];
			for (const path of paths) need(path);
			emit('log', { line: `fake: adding ${paths.length} item(s) as ${str(p.format)}` });
			const node = fileNode(Buffer.from(`fake ${str(p.format)} archive of ${paths.join(',')}`));
			tree.set(archive, node);
			emit('log', { line: `fake: wrote ${archive}` });
			return { ok: true, size: node.data.length };
		}
		case 'disk.parts': {
			const sizeOf = (path: string) =>
				[...tree.entries()].reduce(
					(sum, [k, n]) => sum + (under(path, k) && n.type === 'file' ? sizeOfNode(n) : 0),
					0
				);
			return {
				parts: Object.fromEntries(
					Object.entries(p.parts as Record<string, string[]>).map(([name, paths]) => [
						name,
						// the engine's own folder, which the stand-in keeps no files of
						(name === p.docker ? 6 * 1024 ** 3 : 0) + paths.reduce((n, x) => n + sizeOf(x), 0)
					])
				),
				incomplete: p.docker ? [p.docker] : []
			};
		}
		case 'fs.du': {
			const path = str(p.path);
			need(path);
			const files = [...tree.entries()].filter(([k, n]) => under(path, k) && n.type === 'file');
			return { bytes: files.reduce((a, [, n]) => a + sizeOfNode(n), 0), files: files.length };
		}
		case 'fs.search': {
			const path = str(p.path);
			need(path);
			const q = str(p.query).toLowerCase();
			const limit = Number(p.limit ?? 200);
			const all = [...tree.keys()].filter(
				(k) => k !== path && under(path, k) && nameOf(k).toLowerCase().includes(q)
			);
			const matches = all.slice(0, limit).map((k) => {
				const type = tree.get(k)?.type;
				return { path: k, type: type === 'file' || type === 'dir' ? type : 'other' };
			});
			return { matches, truncated: all.length > limit };
		}
		default:
			throw new FsFail('unknown_op', `unknown op ${op}`);
	}
}
