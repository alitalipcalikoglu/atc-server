// Ops that change one container, compose stack, image, volume, network, pm2 app or systemd unit. Two at once on the same one
// fight (a stop under a restart, a delete under a start, two `compose up`): while one runs, a second
// on that resource is refused with `conflict` and the resource's name, never queued behind it.
//
// A container is one resource however it is named: its name, short id and full id resolve to the
// full id (and its name is held too, so a create of that name waits its turn). A container of a
// compose stack holds the stack shared: other containers of the stack go on, a `compose` op on the
// stack (which holds it alone) is refused while any of them runs, and the other way round.
//
// Images, volumes and networks are resources too: an image by its id and every tag it carries (a
// pull of a tag and a removal by id are the same image), a volume and a network by name. A
// container create holds what it uses shared, so the image, volumes and networks it needs cannot be
// removed under it. Every Docker op holds Docker itself shared; a prune, which removes whatever is
// unused at that moment, holds it alone. A reference Docker could not be asked about (not "unknown"
// but no answer) holds Docker alone too: what it names cannot be told apart from anything else.

export type Lock = {
	key: string;
	/** What the refusal names. */
	label: string;
	/** Held alongside other shared holders; any holder refuses one that wants it alone. */
	shared?: true;
};

/** What a container reference stands for; null when Docker does not know it. */
export type ContainerIdentity = { id: string; name: string; project: string | null };
/** What an image reference stands for; null when Docker does not have it. */
export type ImageIdentity = { id: string; tags: string[] };

/**
 * Set by the Docker ops when they load; tests set their own. A resolver returns null for a reference
 * Docker does not know and throws when Docker could not be asked.
 */
export const lockResolvers: {
	container: (ref: string) => Promise<ContainerIdentity | null>;
	image: (ref: string) => Promise<ImageIdentity | null>;
} = { container: () => Promise.resolve(null), image: () => Promise.resolve(null) };

const alone = new Set<string>();
const sharedBy = new Map<string, number>();

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const unit = (name: string): string => name.replace(/\.service$/, '');
const one = (key: string, label: string): Lock[] => [{ key, label }];
const DOCKER = 'docker';
const dockerShared: Lock = { key: DOCKER, label: 'Docker', shared: true };
const dockerAlone: Lock[] = [{ key: DOCKER, label: 'Docker' }];

/** `nginx`, `library/nginx:latest` and `docker.io/library/nginx:latest` are one image reference. */
export function imageRef(ref: string): string {
	let r = ref.trim().replace(/^(docker\.io|index\.docker\.io|registry-1\.docker\.io)\//, '');
	r = r.replace(/^library\//, '');
	if (r.includes('@')) return r;
	const last = r.slice(r.lastIndexOf('/') + 1);
	return last.includes(':') ? r : `${r}:latest`;
}

const imageLock = (ref: string, shared?: true): Lock => ({
	key: `image-ref:${imageRef(ref)}`,
	label: ref,
	...(shared ? { shared } : {})
});
const volumeLock = (name: string, shared?: true): Lock => ({
	key: `volume:${name}`,
	label: name,
	...(shared ? { shared } : {})
});
const networkLock = (name: string, shared?: true): Lock => ({
	key: `network:${name}`,
	label: name,
	...(shared ? { shared } : {})
});

async function container(ref: string): Promise<Lock[]> {
	let who: ContainerIdentity | null;
	try {
		who = await lockResolvers.container(ref);
	} catch {
		return dockerAlone;
	}
	const bare = ref.replace(/^\//, '');
	// unknown to Docker: the op fails on its own, or a create of that name is under way
	if (!who)
		return [
			{ key: `container:${bare}`, label: bare },
			{ key: `container-name:${bare}`, label: bare },
			dockerShared
		];
	const locks: Lock[] = [
		{ key: `container:${who.id}`, label: who.name },
		{ key: `container-name:${who.name}`, label: who.name },
		dockerShared
	];
	if (who.project) locks.push({ key: `stack:${who.project}`, label: who.project, shared: true });
	return locks;
}

/**
 * A command run inside a container (a dump, a restore, a change of password): the container is held
 * shared, so commands run side by side, while a stop, a removal or a rename, which hold it alone,
 * are refused until they end. A restore was cut in the middle by a stop of its container (audit
 * 2026-12-23).
 */
async function containerShared(ref: string): Promise<Lock[]> {
	let who: ContainerIdentity | null;
	try {
		who = await lockResolvers.container(ref);
	} catch {
		// the command fails on its own when Docker does not answer
		return [dockerShared];
	}
	const bare = ref.replace(/^\//, '');
	if (!who) return [{ key: `container:${bare}`, label: bare, shared: true }, dockerShared];
	const locks: Lock[] = [
		{ key: `container:${who.id}`, label: who.name, shared: true },
		dockerShared
	];
	if (who.project) locks.push({ key: `stack:${who.project}`, label: who.project, shared: true });
	return locks;
}

async function image(ref: string): Promise<Lock[]> {
	let it: ImageIdentity | null;
	try {
		it = await lockResolvers.image(ref);
	} catch {
		return dockerAlone;
	}
	if (!it) return [imageLock(ref), dockerShared];
	const locks: Lock[] = [{ key: `image:${it.id}`, label: ref }, imageLock(ref)];
	for (const t of it.tags) if (imageRef(t) !== imageRef(ref)) locks.push(imageLock(t));
	return [...locks, dockerShared];
}

/** The resources an op changes; none for reads and for ops that change nothing named. */
export async function resourcesOf(op: string, params: unknown): Promise<Lock[]> {
	const p = (params ?? {}) as Record<string, unknown>;
	switch (op) {
		case 'docker.container.rename':
		case 'docker.container.action': {
			const id = str(p.id);
			return id ? container(id) : [];
		}
		case 'docker.exec': {
			const id = str(p.id);
			return id ? containerShared(id) : [];
		}
		case 'docker.container.create': {
			const name = str(p.name);
			if (!name) return [];
			const locks: Lock[] = [
				...one(`container-name:${name.replace(/^\//, '')}`, name),
				dockerShared
			];
			const img = str(p.image);
			if (img) locks.push(imageLock(img, true));
			for (const v of Array.isArray(p.volumes) ? p.volumes : []) {
				const n = str((v as { name?: unknown }).name);
				if (n) locks.push(volumeLock(n, true));
			}
			const extra: unknown[] = Array.isArray(p.extraNetworks) ? p.extraNetworks : [];
			const nets = [p.network, ...extra];
			for (const n of new Set(nets.map(str).filter((x): x is string => !!x)))
				locks.push(networkLock(n, true));
			return locks;
		}
		case 'docker.compose': {
			const project = str(p.project);
			return project ? [...one(`stack:${project}`, project), dockerShared] : [];
		}
		// two pulls of one image, or two ensures of one network, are the same work done twice
		// (two containers made at once both ask): they go together, a removal waits for both
		case 'docker.image.pull': {
			const ref = str(p.image);
			return ref ? [imageLock(ref, true), dockerShared] : [];
		}
		case 'docker.network.ensure': {
			const name = str(p.name);
			return name ? [networkLock(name, true), dockerShared] : [];
		}
		case 'docker.image.remove': {
			const id = str(p.id);
			return id ? image(id) : [];
		}
		case 'docker.volume.create':
		case 'docker.volume.hold':
		case 'docker.volume.remove': {
			const name = str(p.name);
			return name ? [volumeLock(name), dockerShared] : [];
		}
		case 'docker.network.create':
		case 'docker.network.remove': {
			const name = str(p.name);
			return name ? [networkLock(name), dockerShared] : [];
		}
		case 'docker.network.update': {
			const name = str(p.name);
			if (!name) return [];
			const to = str(p.newName);
			return [networkLock(name), ...(to && to !== name ? [networkLock(to)] : []), dockerShared];
		}
		case 'docker.prune':
			return dockerAlone;
		case 'pm2.start':
		case 'pm2.action': {
			const name = str(p.name);
			return name ? [...one(`pm2:${name}`, name), { key: 'pm2', label: 'pm2', shared: true }] : [];
		}
		// every app goes down with it: not under a start or a stop
		case 'pm2.renew':
			return one('pm2', 'pm2');
		case 'service.action': {
			const name = str(p.name);
			return name ? one(`service:${unit(name)}`, unit(name)) : [];
		}
	}
	return [];
}

const free = (l: Lock): boolean => !alone.has(l.key) && (l.shared || !sharedBy.get(l.key));

// Work that was told to stop lets go of what it holds a moment later (its child process has to
// end first). What the panel does next on the same resource (stop the container a restore that ran
// out of time was loading into) arrives within that moment and would be refused for nothing.
let ending = 0;
const letGo = new Set<() => void>();

/** Says that work holding resources was told to stop; call the returned function when it let go. */
export function endingWork(): () => void {
	ending++;
	let done = false;
	return () => {
		if (done) return;
		done = true;
		ending--;
	};
}

/**
 * `claimResources`, but while work that was told to stop still holds something, a refusal is tried
 * again as soon as anything is let go, for `waitMs` at most. With nothing ending it answers at once.
 */
export async function claimAfterEnding(
	locks: readonly Lock[],
	waitMs = 3000
): Promise<(() => void) | { busy: string }> {
	const until = Date.now() + waitMs;
	for (;;) {
		const claim = claimResources(locks);
		const left = until - Date.now();
		if (typeof claim === 'function' || ending === 0 || left <= 0) return claim;
		await new Promise<void>((resolve) => {
			const go = (): void => {
				clearTimeout(timer);
				letGo.delete(go);
				resolve();
			};
			const timer = setTimeout(go, Math.min(left, 250));
			letGo.add(go);
		});
	}
}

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
		for (const go of [...letGo]) go();
	};
}
