// File operations that run as jobs claim the paths they read or write. A new one whose paths are
// the same as, inside or above a claimed path is refused: a delete never runs under a copy of the
// same folder, two moves of one tree never race. Claims go when the work ends, however it ends.
// A path is claimed as written and where it really is on disk (`claimRealPaths`): two operations
// that reach one folder through a symbolic link, or with doubled slashes, conflict too.

const claims = new Map<number, readonly string[]>();
let next = 0;

const trim = (p: string): string => (p.length > 1 ? p.replace(/\/+$/, '') : p);
/** Same path, or one inside the other. */
export function pathsOverlap(a: string, b: string): boolean {
	const x = trim(a);
	const y = trim(b);
	if (x === y || x === '/' || y === '/') return true;
	return x.startsWith(`${y}/`) || y.startsWith(`${x}/`);
}

/** The first claimed path that `paths` would touch; undefined when they are free. */
export function busyPath(paths: readonly string[]): string | undefined {
	for (const held of claims.values())
		for (const h of held) if (paths.some((p) => pathsOverlap(p, h))) return h;
	return undefined;
}

/** Claims `paths` at once; the returned function lets them go (a second call does nothing). */
export function claimPaths(paths: readonly string[]): () => void {
	const id = next++;
	claims.set(id, paths);
	return () => void claims.delete(id);
}

/** Where `paths` are on disk, in the same order (the agent's fs.realpath). */
export type RealPaths = (paths: readonly string[]) => Promise<readonly string[]>;

const normalize = (p: string): string => trim(p.replace(/\/{2,}/g, '/'));

/**
 * Claims `paths` as written and as resolved by `real`: refused with the held path when any of them
 * is taken. Resolving may fail (the agent is away): the written paths still count then.
 */
export async function claimRealPaths(
	paths: readonly string[],
	real: RealPaths
): Promise<{ busy: string } | { release: () => void }> {
	const resolved = await real(paths).catch(() => [] as readonly string[]);
	const all = [...new Set([...paths, ...resolved].map(normalize))];
	// nothing awaited between the check and the claim: two requests cannot both pass
	const busy = busyPath(all);
	return busy ? { busy } : { release: claimPaths(all) };
}

/** Test hook. */
export const resetPathClaims = (): void => claims.clear();
