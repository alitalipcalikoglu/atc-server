// The mount table, read from /proc so that a dead network server cannot block the reader.
import { readFile } from 'node:fs/promises';
import { exec } from './exec.ts';
import { isNetwork, mountAt, parseMounts } from '../../src/lib/shared/node/disk-ask.ts';

/** Mount points of `/proc/self/mountinfo`. */
/** Where the mounts of the remote disks keep what is still to be uploaded (ops/remote-disks.ts). */
export const REMOTE_DISK_CACHE = '/var/cache/atc-server/disks';

export const parseMountPoints = (text: string): string[] => parseMounts(text).map((m) => m.point);
export const mountPoints = async (): Promise<string[]> =>
	parseMountPoints(await readFile('/proc/self/mountinfo', 'utf8'));

/** The mounts at or below `path`: a recursive delete would empty them. */
export const mountsWithin = (points: readonly string[], path: string): string[] =>
	points.filter((p) => p === path || p.startsWith(path === '/' ? '/' : `${path}/`));

/** The mounted disk `path` is on; null for the system disk. */
export function mountOf(points: readonly string[], path: string): string | null {
	const own = points.filter((p) => p !== '/' && (path === p || path.startsWith(`${p}/`)));
	return own.sort((a, b) => b.length - a.length)[0] ?? null;
}

/**
 * Which file system lies at a path, told so that it is known again after a restart of the server: a
 * local one by its own id (device names change places), a network one by its server and folder.
 */
export type FileSystem = { point: string; type: string; id: string };
const FS_KEPT_MS = 10_000;
const known = new Map<string, { at: number; id: string }>();
export async function fileSystemAt(path: string): Promise<FileSystem | null> {
	const m = mountAt(parseMounts(await readFile('/proc/self/mountinfo', 'utf8')), path);
	if (!m) return null;
	const { point, type, source } = m;
	if (isNetwork(m)) return { point, type, id: source };
	const key = `${m.id} ${point}`;
	let last = known.get(key);
	if (!last || Date.now() - last.at > FS_KEPT_MS) {
		const { stdout } = await exec('stat', ['-f', '-c', '%i', '--', point], { timeoutMs: 5000 });
		last = { at: Date.now(), id: stdout.trim() };
		// a disk that was taken out is not asked again: what is past its time goes with the next answer
		for (const [k, v] of known) if (last.at - v.at > FS_KEPT_MS) known.delete(k);
		known.set(key, last);
	}
	return { point, type, id: last.id };
}
export const sameFileSystem = (a: FileSystem, b: FileSystem | null): boolean =>
	a.point === b?.point && a.type === b.type && a.id === b.id;
