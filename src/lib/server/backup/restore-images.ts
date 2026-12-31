// The images of a restore: brought first, and held to the ones that were judged.
import { composeConfig, STACK_FILE } from '#lib/server/docker/compose-run.js';
import { randomBytes } from 'node:crypto';
import { SERVICE_LABEL } from '#lib/docker.js';
import * as m from '#lib/paraglide/messages.js';
import type { RestoreContext } from '#lib/server/backup/restore-context.js';
import {
	create,
	type Definition,
	type DockerCtx,
	errorText,
	fileOf
} from '#lib/server/backup/restore-docker-steps.js';
import { pullWithProgress } from '#lib/server/databases/containers.js';
import { inspectContainer, listImages, placeContainer } from '#lib/server/docker/docker.js';
import { type ImagePins, madeHere, pinnedRef } from '#lib/server/docker/image-pins.js';
import { MAX_COMPOSE_BYTES } from '#lib/server/docker/stacks.js';
import { log } from '#lib/server/log.js';
import { notPinned, pullsAnew, resolvedImages } from '#lib/server/docker/compose-config.js';
import { pinImages } from '#lib/server/docker/compose-pins.js';

/**
 * The images it ran at the backup, by digest, brought here before anything is stopped: a tag that
 * moved on since would start another version on the old data. Without the image the restore ends,
 * unless the admin allowed today's image of the tag; a registry that does not answer is no reason to.
 */
export async function bringImages(ctx: RestoreContext, pins: ImagePins): Promise<ImagePins> {
	const out: ImagePins = {};
	if (Object.keys(pins).length === 0) return out;
	const images = await listImages();
	for (const [name, pin] of Object.entries(pins)) {
		// here under another name (built here, its tag moved on): that one, not the registry
		const here = localImage(images, pin);
		if (here) {
			out[name] = here;
			continue;
		}
		try {
			await pullWithProgress(ctx.a, pin, ctx.emit);
			out[name] = pin;
		} catch (e) {
			// a registry that never had it (an image built here) answers with "access denied"
			const gone =
				/manifest unknown|not found|no such (image|manifest)|pull access denied|repository does not exist/i.test(
					errorText(e)
				);
			if (!gone) throw e;
			if (!ctx.newerImages)
				throw new Error(m.restore_error_image({ name, image: pin }), { cause: e });
			ctx.emit(`-- ${m.restore_note_newer_image({ name, image: pin })}`);
		}
	}
	return out;
}
/** The images of these services are not those of the backup: nothing is started from the file. */
class UnpinnedError extends Error {
	constructor(name: string, services: readonly string[]) {
		super(m.restore_error_unpinned({ name, services: services.join(', ') }));
	}
}
/** The stack's file as it is and with its images pinned. */
async function pinnedText(
	ctx: DockerCtx,
	d: { name: string; dir: string },
	pins: ImagePins
): Promise<{ written: string; pinned: string }> {
	const { content: written } = await ctx.a.call(
		'fs.read',
		{ path: `${d.dir}/${STACK_FILE}`, maxBytes: MAX_COMPOSE_BYTES },
		{ timeoutMs: 20_000 }
	);
	const { yaml: pinned, missed } = pinImages(written, pins);
	// before: a service whose image comes from an anchor or `extends` was left on its tag
	if (missed.length > 0) throw new UnpinnedError(d.name, missed);
	return { written, pinned };
}
/**
 * Whether the stack of the backup can be pinned, asked of the copy of its folder while the present
 * stack still runs. Another failure is no answer (a path only right in its own place): it is asked
 * again before the containers are made.
 */
export async function checkPins(
	ctx: DockerCtx,
	d: { name: string; dir: string },
	pins: ImagePins
): Promise<void> {
	if (Object.keys(pins).length === 0) return;
	const { pinned } = await pinnedText(ctx, d, pins);
	// a name of its own, made new: the folder is the user's, and a file of theirs under a fixed name
	// was written over and deleted
	const file = `.atc-pin-check-${randomBytes(6).toString('hex')}.yaml`;
	const path = `${d.dir}/${file}`;
	await ctx.a.call(
		'fs.write',
		{ path, content: pinned, encoding: 'utf8', mode: 0o640, createOnly: true },
		{ timeoutMs: 20_000 }
	);
	try {
		await assertPinned(ctx, d, file, pins);
	} catch (e) {
		if (e instanceof UnpinnedError) throw e;
		log.info({ err: e, stack: d.name }, 'restore: images not checked ahead');
	} finally {
		await ctx.a.call('fs.delete', { paths: [path], recursive: false }, { timeoutMs: 20_000 });
	}
}
/** Creates it with those images; what has none keeps the tag it was written with. */
export async function createPinned(
	ctx: RestoreContext,
	d: Definition,
	pins: ImagePins
): Promise<void> {
	if (d.kind === 'container') {
		const pin = pins[d.name];
		if (!pin) return create(ctx, d);
		ctx.emit(`-- image ${pin}`);
		// already here: not asked for at the registry again
		for (const name of new Set(['atc', ...d.spec.networks]))
			await ctx.a.call('docker.network.ensure', { name }, { timeoutMs: 60_000 });
		return void (await placeContainer({ ...d.spec, image: pin }, false, ctx.a));
	}
	const { written, pinned } = await pinnedText(ctx, d, pins);
	if (pinned !== written) {
		ctx.emit(
			`-- images pinned: ${Object.entries(pins)
				.map(([k, v]) => `${k} ${v}`)
				.join(', ')}`
		);
		await ctx.a.call(
			'fs.write',
			{
				path: `${d.dir}/${STACK_FILE}`,
				content: pinned,
				encoding: 'utf8',
				mode: 0o640,
				createOnly: false
			},
			{ timeoutMs: 20_000 }
		);
	}
	// also when nothing was written: the image of a service from an `include`d file is not in this
	// one, and it started on its tag unnoticed
	if (Object.keys(pins).length > 0) await assertPinned(ctx, d, STACK_FILE, pins);
	return create(ctx, d);
}
/** Writes the stack's file with its old images pinned next to it (again after a cut: the same). */
export async function writeOldImages(ctx: DockerCtx, d: Extract<Definition, { kind: 'stack' }>) {
	const own = (
		await ctx.a.call(
			'fs.read',
			{ path: `${d.dir}/${STACK_FILE}`, maxBytes: MAX_COMPOSE_BYTES },
			{ timeoutMs: 20_000 }
		)
	).content;
	// each by the name it has here (the one it was pulled under, or its id)
	const images = await listImages();
	const named = Object.fromEntries(
		Object.entries(d.images ?? {}).map(([service, image]) => [
			service,
			localImage(images, image) ?? image
		])
	);
	const { yaml, missed } = pinImages(own, named);
	// the old data waits where it is rather than start under another version
	if (missed.length > 0) throw new UnpinnedError(d.name, missed);
	await ctx.a.call(
		'fs.write',
		{
			path: `${d.dir}/${fileOf(d)}`,
			content: yaml,
			encoding: 'utf8',
			mode: 0o640,
			createOnly: false
		},
		{ timeoutMs: 20_000 }
	);
	await assertPinned(ctx, d, fileOf(d), named);
}
/**
 * Compose's own reading of a pinned file: each service it makes must run its pin. A way of
 * writing YAML the line reader does not know (a quoted name, say) would leave a service on its tag.
 */
async function assertPinned(
	ctx: DockerCtx,
	d: Pick<Extract<Definition, { kind: 'stack' }>, 'name' | 'dir'>,
	file: string,
	pins: ImagePins
): Promise<void> {
	// a server at work on a restore reads a file slowly
	const output = await composeConfig(ctx.a, { project: d.name, dir: d.dir, file }, 120_000);
	const resolved = resolvedImages(output);
	let wrong = notPinned(resolved, pins);
	if (wrong.length > 0) {
		// a tag that names the very image of the pin here starts that image
		const images = await listImages();
		const anew = pullsAnew(output);
		wrong = wrong.filter((s) => anew.has(s) || !sameImage(images, resolved[s], pins[s]));
	}
	if (wrong.length > 0) throw new UnpinnedError(d.name, wrong);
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
	const bare = ref.replace(/^docker\.io\//, '').replace(/^library\//, '');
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
/** The image each service of a stack runs: by digest, or by id for one built here. */
export async function imagesOf(containers: readonly { id: string }[]): Promise<ImagePins> {
	const out: ImagePins = {};
	for (const c of containers) {
		const d = await inspectContainer(c.id);
		if (madeHere(d.image)) continue;
		const key = d.labels[SERVICE_LABEL] ?? d.name;
		const image = pinnedRef(d.image, d.imageDigests ?? []) ?? d.imageId;
		if (image && !(key in out)) out[key] = image;
	}
	return out;
}
