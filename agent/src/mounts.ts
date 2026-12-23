// The mount table, read from /proc so that a dead network server cannot block the reader.
import { readFile } from 'node:fs/promises';
import { parseMounts } from '../../src/lib/shared/node/disk-ask.ts';

/** Mount points of `/proc/self/mountinfo`. */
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
