// Ops that change one container, compose stack, pm2 app or systemd unit. Two at once on the same one
// fight (a stop under a restart, a delete under a start, two `compose up`): while one runs, a second
// on that resource is refused with `conflict` and the resource's name, never queued behind it.
//
// A container is one resource however it is named: its name, short id and full id resolve to the
// full id (and its name is held too, so a create of that name waits its turn). A container of a
// compose stack holds the stack shared: other containers of the stack go on, a `compose` op on the
// stack (which holds it alone) is refused while any of them runs, and the other way round.

export type Lock = {
	key: string;
	/** What the refusal names. */
	label: string;
	/** Held alongside other shared holders; any holder refuses one that wants it alone. */
	shared?: true;
};

/** What a container reference stands for; null when Docker does not know it. */
export type ContainerIdentity = { id: string; name: string; project: string | null };

/** Set by the Docker ops when they load; tests set their own. */
export const lockResolvers: {
	container: (ref: string) => Promise<ContainerIdentity | null>;
} = { container: () => Promise.resolve(null) };

const alone = new Set<string>();
const sharedBy = new Map<string, number>();

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const unit = (name: string): string => name.replace(/\.service$/, '');
const one = (key: string, label: string): Lock[] => [{ key, label }];

async function container(ref: string): Promise<Lock[]> {
	const who = await lockResolvers.container(ref).catch(() => null);
	// unknown to Docker: the op fails on its own; the reference is all there is to hold
	if (!who) return one(`container:${ref}`, ref);
	const locks: Lock[] = [
		{ key: `container:${who.id}`, label: who.name },
		{ key: `container-name:${who.name}`, label: who.name }
	];
	if (who.project) locks.push({ key: `stack:${who.project}`, label: who.project, shared: true });
	return locks;
}

/** The resources an op changes; none for reads and for ops that change nothing named. */
export async function resourcesOf(op: string, params: unknown): Promise<Lock[]> {
	const p = (params ?? {}) as Record<string, unknown>;
	switch (op) {
		case 'docker.container.action': {
			const id = str(p.id);
			return id ? container(id) : [];
		}
		case 'docker.container.create': {
			const name = str(p.name);
			return name ? one(`container-name:${name.replace(/^\//, '')}`, name) : [];
		}
		case 'docker.compose': {
			const project = str(p.project);
			return project ? one(`stack:${project}`, project) : [];
		}
		case 'pm2.start':
		case 'pm2.action': {
			const name = str(p.name);
			return name ? one(`pm2:${name}`, name) : [];
		}
		case 'service.action': {
			const name = str(p.name);
			return name ? one(`service:${unit(name)}`, unit(name)) : [];
		}
	}
	return [];
}

const free = (l: Lock): boolean => !alone.has(l.key) && (l.shared || !sharedBy.get(l.key));

/** Holds the resources until the returned release is called; the one held otherwise. */
export function claimResources(locks: readonly Lock[]): (() => void) | { busy: string } {
	const busy = locks.find((l) => !free(l));
	if (busy) return { busy: busy.label };
	for (const l of locks)
		if (l.shared) sharedBy.set(l.key, (sharedBy.get(l.key) ?? 0) + 1);
		else alone.add(l.key);
	let released = false;
	return () => {
		if (released) return;
		released = true;
		for (const l of locks) {
			if (!l.shared) {
				alone.delete(l.key);
				continue;
			}
			const n = (sharedBy.get(l.key) ?? 1) - 1;
			if (n > 0) sharedBy.set(l.key, n);
			else sharedBy.delete(l.key);
		}
	};
}
