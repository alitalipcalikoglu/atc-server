// The way back of a restore of Docker's parts: the containers and the stack as they were before it,
// from the restore itself or from its journal after a restart of the panel.
import { SERVICE_LABEL } from '#lib/docker.js';
import * as m from '#lib/paraglide/messages.js';
import { exists } from '#lib/server/backup/restore-context.js';
import {
	containersOf,
	create,
	type Definition,
	type DockerCtx,
	errorText,
	fileOf,
	makeVolume,
	start,
	up,
	volumesOf,
	watchRestored
} from '#lib/server/backup/restore-docker-steps.js';
import { fillVolume } from '#lib/server/backup/restore-docker-steps.js';
import { writeOldImages } from '#lib/server/backup/restore-images.js';
import { localImage } from '#lib/server/docker/image-pins.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { pullWithProgress } from '#lib/server/databases/containers.js';
import { STACK_FILE } from '#lib/server/docker/compose-run.js';
import {
	type ContainerCreateInput,
	listImages,
	placeContainer
} from '#lib/server/docker/docker.js';
import type { JournalStep } from '#lib/server/platform/undo-steps.js';
import type { DockerContainer } from '#lib/shared/agent/ops.js';
import { dirname } from 'node:path';
import { z } from 'zod';

/**
 * The old container as the journal keeps it. Its variables (passwords, keys) are not
 * written into the journal as they are: encrypted with the panel's key.
 */
export function journalDefinition(d: Extract<Definition, { kind: 'container' }>) {
	return { ...d, spec: { ...d.spec, env: {} }, envEnc: encryptSecret(JSON.stringify(d.spec.env)) };
}

/** The old container or stack, read back from the journal. */
function definitionOf(
	old: NonNullable<Extract<JournalStep, { op: 'docker-back' }>['old']>
): Definition {
	if (old.kind === 'stack') return old;
	const { envEnc, ...rest } = old;
	const env = envEnc
		? z.record(z.string(), z.string()).parse(JSON.parse(decryptSecret(envEnc)))
		: (old.spec.env as Record<string, string>);
	return { ...rest, spec: { ...(rest.spec as ContainerCreateInput), env } };
}

/**
 * Makes the old container or stack again with the very images it ran. By the tag, a tag
 * that moved on since would start another version on the old data. The image by id when it is
 * still here, else by digest from the registry; without either the step ends, and the old data
 * waits where it is (another version is never started on it unasked).
 */
async function createOld(ctx: DockerCtx, d: Definition): Promise<void> {
	if (d.kind === 'stack') {
		if (fileOf(d) === STACK_FILE) return create(ctx, d);
		const images = await listImages();
		for (const [service, image] of Object.entries(d.images ?? {}))
			if (!localImage(images, image)) {
				if (!image.includes('@sha256:'))
					throw new Error(m.restore_error_old_image({ name: service, image }));
				await pullWithProgress(ctx.a, image, ctx.emit).catch((e: unknown) => {
					throw new Error(m.restore_error_old_image({ name: service, image }), { cause: e });
				});
			}
		ctx.emit(`-- images of the old containers: ${Object.values(d.images ?? {}).join(', ')}`);
		await writeOldImages(ctx, d);
		return create(ctx, d);
	}
	if (!d.imageId && !d.imageRef) return create(ctx, d);
	for (const name of new Set(['atc', ...d.spec.networks]))
		await ctx.a.call('docker.network.ensure', { name }, { timeoutMs: 60_000 });
	if (d.imageId)
		try {
			return void (await placeContainer({ ...d.spec, image: d.imageId }, false, ctx.a));
		} catch (e) {
			if (!/no such image|not found/i.test(errorText(e))) throw e;
		}
	const gone = d.imageRef ?? d.imageId ?? d.spec.image;
	if (!d.imageRef) throw new Error(m.restore_error_old_image({ name: d.name, image: gone }));
	ctx.emit(`-- image ${(d.imageId ?? '').slice(0, 19)} is gone here: ${d.imageRef}`);
	try {
		await pullWithProgress(ctx.a, d.imageRef, ctx.emit);
	} catch (e) {
		throw new Error(m.restore_error_old_image({ name: d.name, image: gone }), { cause: e });
	}
	await placeContainer({ ...d.spec, image: d.imageRef }, false, ctx.a);
}

/**
 * Starts what ran before the restore, and only that. Before: a stack stopped on purpose, or a
 * container stopped by hand, was started by a restore that was taken back. A journal written
 * before the state was kept starts everything, as it did then.
 */
async function startOld(ctx: DockerCtx, d: Definition): Promise<void> {
	if (d.kind === 'container') {
		if (d.running === false) return ctx.emit(`-- ${d.name} was stopped: left stopped`);
		return void (await start(ctx, d.name));
	}
	/** What came back is told when it does not stay up; there is nothing further to go back to. */
	const upAgain = async (): Promise<void> => {
		await up(ctx, d);
		await watchRestored(ctx, d).catch((e: unknown) => ctx.emit(`!! ${errorText(e)}`));
	};
	if (!d.running && !d.runningContainers) return upAgain();
	const made = await containersOf(d);
	if (made.length === 0) return;
	// by container (before: replicas of one service, some stopped by hand); 1.51.0 kept services
	const key = (c: DockerContainer) =>
		d.runningContainers ? c.name : (c.labels[SERVICE_LABEL] ?? c.name);
	const ran = new Set(d.runningContainers ?? d.running);
	// all of them ran: as `up` starts them, in the order of their dependencies
	if (made.every((c) => ran.has(key(c)))) return upAgain();
	for (const c of made)
		if (ran.has(key(c))) await start(ctx, c.name);
		else ctx.emit(`-- ${c.name} was stopped: left stopped`);
}

/**
 * The journal's step for the containers a Docker restore replaced: the new volumes go, each old one
 * still waiting where it was set aside comes back, and the old containers are made and started
 * again. Safe to run again: a volume already back waits nowhere, a container already made is not
 * made twice.
 */
export async function putDockerBack(
	step: Extract<JournalStep, { op: 'docker-back' }>,
	ctx: DockerCtx
): Promise<void> {
	const source = { name: step.name, volumes: step.volumes.map((name) => ({ name })) };
	const before = new Map(Object.entries(step.before));
	const waiting = new Map<string, string>();
	for (const [v, path] of Object.entries(step.aside))
		if (await exists(ctx.a, path)) waiting.set(v, path);
	// only the volumes the restore added go. One still waiting for its old data is filled in
	// place, not removed: after a cut in the middle, the old containers made by then use it, and
	// the engine would refuse to remove it
	for (const v of (await volumesOf(source)).keys())
		if (!before.has(v))
			await ctx.a.call('docker.volume.remove', { name: v }, { timeoutMs: 60_000 });
	const old = step.old ? definitionOf(step.old) : null;
	try {
		// a stack is always made to the end: after a cut in the middle some of its containers are
		// there and some not, and `compose create` adds only what is missing
		if (old && (old.kind === 'stack' || (await containersOf(old)).length === 0))
			await createOld(ctx, old);
		const now = await volumesOf(source);
		for (const [v, path] of waiting) {
			if (!now.has(v)) await makeVolume(ctx, v, step.labelled?.includes(v) ? step.name : undefined);
			await fillVolume(ctx, before.get(v)!, path);
		}
		if (old) await startOld(ctx, old);
		// made and started from the pinned file: it has done its work
		if (old?.kind === 'stack' && fileOf(old) !== STACK_FILE)
			await ctx.a
				.call('fs.delete', { paths: [`${old.dir}/${fileOf(old)}`], recursive: false })
				.catch(() => undefined);
	} catch (e) {
		// the admin hears where the old data waits: it is there and nowhere else
		const left = [];
		for (const path of waiting.values()) if (await exists(ctx.a, path)) left.push(path);
		if (!left.length) throw e;
		throw new Error(`${errorText(e)}. ${m.restore_error_kept({ path: dirname(left[0]) })}`, {
			cause: e
		});
	}
}
