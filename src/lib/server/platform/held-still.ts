// What a backup has stopped for its copy, for whoever watches whether things run: the time they are
// away on purpose is no failure of theirs. Kept in memory: after a restart of the panel they are
// started again at once.

/** A program that was started again may need this long until it answers. */
export const START_GRACE_MS = 2 * 60_000;

/** By the name of the process or container: what it is known by, and until when it counts. */
const still = new Map<string, { keys: readonly string[]; until: number }>();

export const appKey = (id: string): string => `app:${id}`;
/** `ref`: a stack's service or a container's name (containerRef in src/lib/docker.ts). */
export const containerKey = (ref: string): string => `container:${ref}`;
/** A port published on this server, which a site may lead to by its number. */
export const portKey = (port: number | string): string => `port:${port}`;

/** `name` is being stopped for a backup. */
export const heldStill = (name: string, keys: readonly string[]): void =>
	void still.set(name, { keys, until: Infinity });

/** It was started again (`ok`), or could not be: then it is down like anything else that is. */
export function runsAgain(name: string, ok: boolean, now = Date.now()): void {
	const held = still.get(name);
	if (!held) return;
	if (ok) still.set(name, { ...held, until: now + START_GRACE_MS });
	else still.delete(name);
}

/** Whether one of `keys` was stopped for a backup at any time since `since`. */
export function wasHeldStill(keys: readonly string[], since = Date.now()): boolean {
	// (a look that began earlier than this one may still ask)
	for (const [name, held] of still) if (held.until < since - START_GRACE_MS) still.delete(name);
	return [...still.values()].some((h) => h.until >= since && h.keys.some((k) => keys.includes(k)));
}

/** Tests: nothing is stopped. */
export const forgetHeldStill = (): void => still.clear();
