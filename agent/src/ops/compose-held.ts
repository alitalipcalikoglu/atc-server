// The files a stack is put together from, held for as long as one command works with them. Compose
// reads them by their paths, several times over (to resolve the stack, to compare it, to start it),
// and whoever may write to the folder of the stack decides each time what a path names. So each
// file is read once, below held folders, and kept in a folder of root's own; that copy is what is
// judged. Compose runs with the copies laid over the folder of the stack, in a mount namespace of
// its own: every path stays the one the file was written for, a changed file is not seen, and
// neither is one that turns up where there was none.
import { constants } from 'node:fs';
import {
	type FileHandle,
	lstat,
	mkdir,
	mkdtemp,
	open,
	readlink,
	realpath,
	rm,
	rmdir,
	symlink,
	writeFile
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { errMessage } from '../../../src/lib/shared/error-message.ts';
import { mountsWithin } from '../../../src/lib/shared/node/disk-ask.ts';
import { exec } from '../exec.ts';
import { mountPoints } from '../mounts.ts';
import { held, pinBelow, pinDir } from '../pinned.ts';

/** The longest file that is held; a Compose file has a limit of its own (`RAW_MAX_BYTES`). */
const HELD_MAX_BYTES = 4 * 1024 * 1024;
const MAX_LINKS = 40;

/** A file of the stack that is not taken, and why. */
export class NotTaken extends Error {}

/**
 * `$1`: root's folder, `$2`: the folder of the stack, then the disks mounted in it, `--` and the
 * command. The paths of the overlay are both below root's folder: a path of the user's could hold
 * the signs the mount options are written with.
 */
const OVER = `set -e
t=$1 d=$2; shift 2
mount --rbind -- "$d" "$t/below"
mount -t overlay -o "ro,lowerdir=$t/layer:$t/below" atc-compose "$d"
while [ "$1" != -- ]; do mount --rbind -- "$t/below/$1" "$d/$1"; shift; done
shift
cd -- "$d"
exec "$@"`;

export type Command = { cmd: string; args: string[] };

export class HeldProject {
	private readonly known = new Map<string, Promise<Buffer | null>>();
	/** What was read, by where it lies: a file has one content here whatever names lead to it. */
	private readonly kept = new Map<string, Buffer | null>();
	private last: Promise<unknown> = Promise.resolve();
	private disks: string[] = [];
	/** The folder of the stack as it was named, and by its real path. */
	readonly dir: string;
	readonly root: string;
	private readonly folder: string;
	private readonly top: FileHandle;
	private constructor(dir: string, root: string, folder: string, top: FileHandle) {
		this.dir = dir;
		this.root = root;
		this.folder = folder;
		this.top = top;
	}

	static async of(dir: string): Promise<HeldProject> {
		const root = await realpath(dir).catch((e: unknown) => {
			throw new AgentError('not_found', `${dir}: ${errMessage(e)}`);
		});
		const top = await pinDir(root);
		// In memory, where a system with systemd has /run: a system whose own disk is an overlay (one in
		// a container) refuses the sign for "nothing here" on it, and no stack could be made there.
		const folder = await mkdtemp('/run/atc-compose-').catch(() =>
			mkdtemp(join(tmpdir(), 'atc-compose-'))
		);
		// as open as the folder it stands for: root's own folder around it keeps everybody out
		await mkdir(join(folder, 'layer'), { mode: (await top.stat()).mode & 0o777 });
		await mkdir(join(folder, 'below'));
		return new HeldProject(dir, root, folder, top);
	}

	/**
	 * The file at `path` (below the folder of the stack) as it is from now on; null when there is
	 * none, which is held too. Throws `NotTaken` for one that leads out of the folder or is no file.
	 */
	take(path: string): Promise<Buffer | null> {
		let taken = this.known.get(path);
		if (!taken) {
			// one after another: a second name of a file finds it read, never half of it
			taken = this.last.then(() => this.read(path));
			this.last = taken.catch(() => undefined);
			this.known.set(path, taken);
		}
		return taken;
	}

	/** The folder of the copy that stands for the folder `at` of the stack. */
	private async layer(at: readonly string[]): Promise<string> {
		let dir = join(this.folder, 'layer');
		for (const [i, name] of at.entries()) {
			dir = join(dir, name);
			const there = await lstat(dir).catch(() => null);
			if (there?.isDirectory()) continue;
			// what was a link or no folder a moment ago is one now
			if (there) throw new NotTaken('changed while it was read');
			const real = await pinBelow(held(this.top), at.slice(0, i + 1).join('/'));
			if (!real) throw new NotTaken('changed while it was read');
			try {
				await mkdir(dir, { mode: (await real.stat()).mode & 0o777 });
			} finally {
				await real.close();
			}
		}
		return dir;
	}

	private async read(path: string): Promise<Buffer | null> {
		if (!path.startsWith(`${this.root}/`)) throw new NotTaken('outside the project');
		const way = path.slice(this.root.length + 1).split('/');
		const at: string[] = [];
		for (let links = 0; way.length > 0;) {
			const name = way.shift()!;
			if (name === '' || name === '.') continue;
			if (name === '..') {
				if (at.pop() === undefined) throw new NotTaken('a link out of the project');
				continue;
			}
			const place = [...at, name].join('/');
			const before = way.length === 0 ? this.kept.get(place) : undefined;
			if (before !== undefined) return before;
			const dir = await pinBelow(held(this.top), at.join('/'));
			if (!dir) throw new NotTaken('changed while it was read');
			try {
				const st = await lstat(held(dir, name)).catch((e: NodeJS.ErrnoException) => {
					if (e.code === 'ENOENT') return null;
					throw e;
				});
				const copy = join(await this.layer(at), name);
				if (!st) {
					// the sign for "nothing here", whatever turns up in the folder below
					if (await lstat(copy).catch(() => null)) throw new NotTaken('changed while it was read');
					await exec('mknod', ['--', copy, 'c', '0', '0'], { timeoutMs: 10_000 });
					this.kept.set(place, null);
					return null;
				}
				if (st.isSymbolicLink()) {
					const target = await readlink(held(dir, name));
					if (++links > MAX_LINKS) throw new NotTaken('a link that leads nowhere');
					if (target.startsWith('/')) {
						if (target !== this.root && !target.startsWith(`${this.root}/`))
							throw new NotTaken('a link out of the project');
						at.length = 0;
						way.unshift(...target.slice(this.root.length).split('/'));
					} else way.unshift(...target.split('/'));
					await symlink(target, copy).catch(async (e: NodeJS.ErrnoException) => {
						// on the way to an earlier file already
						if (e.code !== 'EEXIST' || (await readlink(copy).catch(() => null)) !== target)
							throw new NotTaken('changed while it was read');
					});
					continue;
				}
				if (st.isDirectory() && way.some((p) => p !== '' && p !== '.')) {
					at.push(name);
					continue;
				}
				if (!st.isFile() || way.length > 0) throw new NotTaken('not a file that can be read');
				const data = await this.copy(held(dir, name), copy);
				this.kept.set(place, data);
				return data;
			} finally {
				await dir.close();
			}
		}
		throw new NotTaken('not a file that can be read');
	}

	private async copy(from: string, to: string): Promise<Buffer> {
		// not blocking: a pipe put there meanwhile would hold the reader for ever
		const file = await open(
			from,
			constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
		).catch(() => {
			throw new NotTaken('not a file that can be read');
		});
		try {
			const st = await file.stat();
			if (!st.isFile() || st.size > HELD_MAX_BYTES)
				throw new NotTaken('not a file that can be read');
			// one byte more than may be there tells a file that grows
			const buf = Buffer.alloc(st.size + 1);
			let length = 0;
			for (let n = -1; n !== 0 && length < buf.length; length += n)
				n = (await file.read(buf, length, buf.length - length)).bytesRead;
			if (length > st.size) throw new NotTaken('changed while it was read');
			const data = buf.subarray(0, length);
			// the mode goes into an image that copies the file
			await writeFile(to, data, { mode: st.mode & 0o777, flag: 'wx' }).catch(
				(e: NodeJS.ErrnoException) => {
					// a link or nothing a moment ago
					throw e.code === 'EEXIST' ? new NotTaken('changed while it was read') : e;
				}
			);
			return data;
		} finally {
			await file.close();
		}
	}

	/** Looks whether commands can be given the held files here; asked before the first one. */
	async ready(): Promise<void> {
		const disks = mountsWithin(await mountPoints(), this.root)
			.filter((p) => p !== this.root)
			.map((p) => p.slice(this.root.length + 1));
		// a mount brings what is mounted in it along
		this.disks = [...new Set(disks)].filter((d) => !disks.some((o) => d.startsWith(`${o}/`)));
		for (const path of this.known.keys())
			if (this.disks.some((d) => path.startsWith(`${this.root}/${d}/`)))
				throw new AgentError(
					'bad_request',
					`${path}: a file of the stack on a disk that is mounted in the folder of the stack`
				);
		const { cmd, args } = this.inside('true', []);
		await exec(cmd, args, { timeoutMs: 60_000 }).catch((e: unknown) => {
			throw new AgentError(
				'exec_failed',
				`the files of ${this.root} could not be held while Compose reads them, so nothing was started: ${errMessage(e)}`
			);
		});
	}

	/** The command as it is run with the held files in place of the ones that lie there. */
	inside(cmd: string, args: readonly string[]): Command {
		return {
			cmd: 'unshare',
			args: [
				'--mount',
				'--',
				'sh',
				'-c',
				OVER,
				'sh',
				this.folder,
				this.root,
				...this.disks,
				'--',
				cmd,
				...args
			]
		};
	}

	async close(): Promise<void> {
		await this.top.close().catch(() => undefined);
		// The mounts were the commands' own. Empty or not at all: nothing below the stack's folder is
		// ever removed from here.
		await rmdir(join(this.folder, 'below'));
		await rm(this.folder, { recursive: true, force: true });
	}
}
