// The exact images a stack or container runs, by digest (`repo@sha256:…`), so a rollback or a
// restore brings back those images even when their tags have moved on since.
import { repoOf } from '#lib/shared/image-ref.js';
import { BUILT_PREFIX } from '#lib/shared/built-image.js';
import { SERVICE_LABEL } from '#lib/docker.js';
import {
	inspectContainer,
	listContainers,
	type ContainerDetail
} from '#lib/server/docker/docker.js';

/** Service (or container name) → `repo@sha256:…`. */
export type ImagePins = Record<string, string>;

/** Docker writes official images without their registry and `library/`. */
const familiar = (repo: string): string =>
	repo
		.replace(/^(docker\.io|index\.docker\.io|registry-1\.docker\.io)\//, '')
		.replace(/^library\//, '');

/**
 * The digest reference of the image a container was created from: the one of its own repository
 * when the image is known under several names; null for an image built or loaded here (no digest).
 */
export function pinnedRef(image: string, digests: readonly string[]): string | null {
	const valid = digests.filter((d) => /@sha256:[a-f0-9]{64}$/.test(d));
	const repo = familiar(repoOf(image));
	return valid.find((d) => familiar(repoOf(d)) === repo) ?? valid[0] ?? null;
}

/**
 * An image built from a repository: its tag is made once and never moves, so the name is as good as
 * a digest, and no registry can be asked for either.
 */
export const madeHere = (image: string): boolean => image.startsWith(BUILT_PREFIX);

type Ran = Pick<ContainerDetail, 'name' | 'image' | 'labels' | 'imageDigests' | 'imageId'>;
/**
 * What names an image without a digest (loaded or made here by hand) exactly, on this server only: a
 * way back that had its tag alone could start what the tag means by then.
 */
const idOf = (d: Ran): string | null =>
	/^sha256:[a-f0-9]{64}$/.test(d.imageId ?? '') ? d.imageId! : null;

/**
 * Pins of the containers given, by compose service (or the container's name). `here`: for a way back
 * on this server, where an image without a digest is known by its id.
 */
export function pinsOf(details: readonly Ran[], { here = false } = {}): ImagePins {
	const out: ImagePins = {};
	for (const d of details) {
		if (madeHere(d.image)) continue;
		const pin = pinnedRef(d.image, d.imageDigests ?? []) ?? (here ? idOf(d) : null);
		const key = d.labels[SERVICE_LABEL] ?? d.name;
		if (pin && !(key in out)) out[key] = pin;
	}
	return out;
}

/** Where the digests of a stack do not say exactly what runs. */
export type PinDoubts = {
	/** Services whose image has neither a digest nor an id: known by its tag alone. */
	loose: string[];
	/** Services whose containers run different images; the pins name the first one's. */
	mixed: string[];
};
export function pinDoubts(details: readonly Ran[]): PinDoubts {
	const seen = new Map<string, Set<string | null>>();
	for (const d of details) {
		const key = d.labels[SERVICE_LABEL] ?? d.name;
		// (what the panel built has a name of its own for each build)
		const pin = madeHere(d.image) ? d.image : (pinnedRef(d.image, d.imageDigests ?? []) ?? idOf(d));
		seen.set(key, (seen.get(key) ?? new Set()).add(pin));
	}
	const where = (is: (pins: Set<string | null>) => boolean): string[] =>
		[...seen]
			.filter(([, pins]) => is(pins))
			.map(([key]) => key)
			.sort();
	return { loose: where((p) => p.has(null)), mixed: where((p) => p.size > 1) };
}

/** The digest of a reference (`sha256:…`), or null. */
export const digestOf = (ref: string): string | null =>
	/@(sha256:[a-f0-9]{64})$/.exec(ref)?.[1] ?? null;

/**
 * Every digest the image of each running service is known under, per compose project. The tag of
 * the image may name a newer one here already: another project's update brought it.
 */
export async function runningDigests(
	projects: readonly string[]
): Promise<Map<string, Record<string, string[]>>> {
	const out = new Map<string, Record<string, string[]>>();
	for (const c of await listContainers(true)) {
		if (!c.composeProject || !projects.includes(c.composeProject)) continue;
		// one that went meanwhile says nothing
		const d = await inspectContainer(c.id).catch(() => null);
		const service = d?.labels[SERVICE_LABEL];
		const digests = (d?.imageDigests ?? []).map(digestOf).filter((x) => x !== null);
		if (!service || digests.length === 0) continue;
		const own = out.get(c.composeProject) ?? {};
		own[service] ??= digests;
		out.set(c.composeProject, own);
	}
	return out;
}

/**
 * What the containers of a compose project run right now. With `doubt` it is for a way back: images
 * without a digest by their id, and what stays uncertain is told.
 */
export async function stackPins(
	project: string,
	doubt?: (d: PinDoubts) => void
): Promise<ImagePins> {
	const own = (await listContainers(true)).filter((c) => c.composeProject === project);
	const details = await Promise.all(own.map((c) => inspectContainer(c.id)));
	doubt?.(pinDoubts(details));
	return pinsOf(details, { here: doubt !== undefined });
}

/** Whether the name a service asks for and its pin are one image on this server. */
export function sameImage(
	images: readonly { id: string; tags: string[]; digests?: string[] }[],
	ref: string | null | undefined,
	pin: string
): boolean {
	if (!ref) return false;
	const named = images.find((i) => i.tags.some((t) => imageKey(t) === imageKey(ref)));
	// one built here is pinned by its short id already
	const pinned = images.some((i) => i.id === pin) ? pin : localImage(images, pin);
	return (
		named !== undefined &&
		pinned !== null &&
		(named.id === pinned || (named.digests?.includes(pinned) ?? false))
	);
}

/** `nginx`, `library/nginx:latest` and `docker.io/library/nginx:latest` are one name. */
const imageKey = (ref: string): string => {
	const bare = familiar(ref);
	return bare.slice(bare.lastIndexOf('/') + 1).includes(':') ? bare : `${bare}:latest`;
};
/**
 * How the image `ref` (a `repo@sha256:…` digest, or the `sha256:<64 hex>` id a container names) is
 * named here: the digest itself when an image here has it, else the id (12 hex, as the image list
 * gives it) of the image with that content, whatever its name now; null when none is here.
 * Before: the full id never matched the short ones, and an image built here, whose name moved on,
 * was asked for at a registry that never had it.
 */
export function localImage(
	images: readonly { id: string; digests?: string[] }[],
	ref: string
): string | null {
	if (images.some((i) => i.digests?.includes(ref))) return ref;
	const hash = /sha256:([a-f0-9]{64})$/.exec(ref)?.[1];
	if (!hash) return null;
	const same = images.find(
		(i) =>
			i.id === hash.slice(0, 12) || (i.digests ?? []).some((d) => d.endsWith(`@sha256:${hash}`))
	);
	return same?.id ?? null;
}
