// Paths no operation deletes, moves or replaces, and a look at where a path really leads.
import { readlink, realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';
import { mountsWithin } from '../../src/lib/shared/node/disk-ask.ts';
import { isProtected } from '../../src/lib/shared/node/protected-paths.ts';
import { mountPoints } from './mounts.ts';
import { held } from './pinned.ts';

export { isProtected };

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

/**
 * Where an entry really is: the links on the way to it followed, its own name kept, since what is
 * renamed or deleted is the link itself. By the path as written, `/srv/media/remote` with
 * `/srv/media` leading to `/mnt` named no mounted disk, and a delete went on to empty it.
 */
export const entryAt = async (path: string): Promise<string> => {
	const p = resolve(path);
	return join(await realPathOf(dirname(p)), basename(p));
};

/** Where an entry of a held folder is: what its path names by now does not matter. */
export const entryIn = async (folder: { fd: number }, path: string): Promise<string> =>
	join(await readlink(held(folder)), basename(resolve(path)));

/**
 * Throws for an entry that may be neither deleted nor moved away, wherever its path leads. With
 * `folder`, the held folder it is taken from: a folder on the way that is swapped for a link after
 * the look would lead the work somewhere nobody looked.
 */
export async function assertMayGo(path: string, folder?: { fd: number }): Promise<void> {
	const real = await (folder ? entryIn(folder, path) : entryAt(path));
	if (isProtected(path) || isProtected(real))
		throw new AgentError('forbidden', `${path}: protected path`);
	const [mounted] = mountsWithin(await mountPoints(), real);
	if (mounted) throw new AgentError('forbidden', `${mounted}: a disk is mounted here`);
}
