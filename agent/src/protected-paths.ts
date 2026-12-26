// Paths no operation deletes, moves or replaces, and a look at where a path really leads.
import { realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { DEFAULT_REPO_PATH } from '../../src/lib/shared/agent/ops.ts';
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';
import { mountsWithin } from '../../src/lib/shared/node/disk-ask.ts';
import { mountPoints } from './mounts.ts';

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

/**
 * Where an entry really is: the links on the way to it followed, its own name kept, since what is
 * renamed or deleted is the link itself. By the path as written, `/srv/media/remote` with
 * `/srv/media` leading to `/mnt` named no mounted disk, and a delete went on to empty it.
 */
export const entryAt = async (path: string): Promise<string> => {
	const p = resolve(path);
	return join(await realPathOf(dirname(p)), basename(p));
};

/** Throws for an entry that may be neither deleted nor moved away, wherever its path leads. */
export async function assertMayGo(path: string): Promise<void> {
	const real = await entryAt(path);
	if (isProtected(path) || isProtected(real))
		throw new AgentError('forbidden', `${path}: protected path`);
	const [mounted] = mountsWithin(await mountPoints(), real);
	if (mounted) throw new AgentError('forbidden', `${mounted}: a disk is mounted here`);
}
