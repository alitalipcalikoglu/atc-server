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

/** Pins of the containers given, by compose service (or the container's name). */
export function pinsOf(
	details: readonly Pick<ContainerDetail, 'name' | 'image' | 'labels' | 'imageDigests'>[]
): ImagePins {
	const out: ImagePins = {};
	for (const d of details) {
		if (madeHere(d.image)) continue;
		const pin = pinnedRef(d.image, d.imageDigests ?? []);
		const key = d.labels[SERVICE_LABEL] ?? d.name;
		if (pin && !(key in out)) out[key] = pin;
	}
	return out;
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

/** What the containers of a compose project run right now. */
export async function stackPins(project: string): Promise<ImagePins> {
	const own = (await listContainers(true)).filter((c) => c.composeProject === project);
	return pinsOf(await Promise.all(own.map((c) => inspectContainer(c.id))));
}
