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

import type { OpName, OpParams } from '../../src/lib/shared/agent/ops.ts';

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
 * are refused until they end. A restore was cut in the middle by a stop of its container.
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

/** What each op holds, by its own parameters. */
type LockTable = { [N in OpName]?: (p: OpParams<N>) => Lock[] | Promise<Lock[]> };

const pm2App = ({ name }: { name: string }): Lock[] => [
	...one(`pm2:${name}`, name),
	{ key: 'pm2', label: 'pm2', shared: true }
];
const volumeAlone = ({ name }: { name: string }): Lock[] => [volumeLock(name), dockerShared];
const networkAlone = ({ name }: { name: string }): Lock[] => [networkLock(name), dockerShared];

/**
 * The ops that hold a resource. One without a line here holds none: `resource-lock.test.ts` lists
 * those by name, so a new op is decided about and not forgotten.
 */
export const LOCKS: LockTable = {
	'docker.container.rename': ({ id }) => container(id),
	'docker.container.action': ({ id }) => container(id),
	'docker.exec': ({ id }) => containerShared(id),
	'docker.container.create': (p) => [
		...one(`container-name:${p.name.replace(/^\//, '')}`, p.name),
		dockerShared,
		imageLock(p.image, true),
		...p.volumes.map((v) => volumeLock(v.name, true)),
		...[...new Set([p.network, ...(p.extraNetworks ?? [])])]
			.filter((n): n is string => !!n)
			.map((n) => networkLock(n, true))
	],
	'docker.compose': ({ project }) => [...one(`stack:${project}`, project), dockerShared],
	// two pulls of one image, or two ensures of one network, are the same work done twice
	// (two containers made at once both ask): they go together, a removal waits for both
	// never the target of a clean-up while it is made
	'docker.image.build': (p) => [imageLock(p.tag), dockerShared],
	'docker.image.load': (p) => [imageLock(p.tag), ...(p.as ? [imageLock(p.as)] : []), dockerShared],
	'docker.image.pull': (p) => [imageLock(p.image, true), dockerShared],
	'docker.network.ensure': ({ name }) => [networkLock(name, true), dockerShared],
	'docker.image.remove': ({ id }) => image(id),
	'docker.volume.create': volumeAlone,
	'docker.volume.hold': volumeAlone,
	'docker.volume.remove': volumeAlone,
	'docker.network.create': networkAlone,
	'docker.network.remove': networkAlone,
	'docker.network.update': ({ name, newName }) => [
		networkLock(name),
		...(newName && newName !== name ? [networkLock(newName)] : []),
		dockerShared
	],
	'docker.prune': () => dockerAlone,
	'pm2.start': pm2App,
	'pm2.action': pm2App,
	// every app goes down with it: not under a start or a stop
	'pm2.renew': () => one('pm2', 'pm2'),
	'service.action': ({ name }) => one(`service:${unit(name)}`, unit(name))
};

/** The resources an op changes, by parameters that were checked; none for one without a line. */
export async function resourcesOf<N extends OpName>(op: N, params: OpParams<N>): Promise<Lock[]> {
	return (await LOCKS[op]?.(params)) ?? [];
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
