// What the parts of a restore of Docker have in common: the definition in the archive, making and starting it, taking a container away.
import { setTimeout as sleep } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import * as m from '#lib/paraglide/messages.js';
import { type DockerSource, sourceTag } from '#lib/server/backup/backup-docker.js';
import { type RestoreContext } from '#lib/server/backup/restore-context.js';
import { pullWithProgress } from '#lib/server/databases/containers.js';
import { type ContainerCreateInput, placeContainer } from '#lib/server/docker/docker.js';
import type { ImagePins } from '#lib/server/docker/image-pins.js';
import { STACK_FILE, STACK_IDLE_MS } from '#lib/server/docker/stacks.js';
import { errMessage } from '#lib/shared/error-message.js';
import type { ResticSnapshot } from '#lib/shared/agent/ops.js';
import { AgentError } from '#lib/shared/agent/protocol.js';

export const withTags = (snapshots: readonly ResticSnapshot[], ...tags: string[]) =>
	snapshots.find((s) => tags.every((t) => s.tags.includes(t)));
const WAIT_TRIES = 180;
export async function until(what: string, test: () => Promise<boolean>, ms = 1000): Promise<void> {
	for (let i = 0; i < WAIT_TRIES; i++) {
		if (await test()) return;
		await sleep(ms);
	}
	throw new Error(m.restore_error_no_answer({ name: what }));
}

export const notThere = (e: unknown): boolean => e instanceof AgentError && e.code === 'not_found';

/**
 * Stops a container before it goes, so that a database closes its files. One that is not there is
 * gone already. A stop that failed is said and the removal still tried; a removal that failed is
 * thrown with its own reason: what comes next would only fail on "the name is in use" and hide it.
 */
export async function takeAway(ctx: DockerCtx, name: string): Promise<void> {
	const act = (action: 'stop' | 'remove') =>
		ctx.a.call(
			'docker.container.action',
			{ id: name, action, timeoutSec: 60 },
			{ timeoutMs: 180_000 }
		);
	await act('stop').catch((e: unknown) => {
		if (!notThere(e)) ctx.emit(`-- ${name} was not stopped: ${errMessage(e)}`);
	});
	await act('remove').catch((e: unknown) => {
		if (!notThere(e)) throw new Error(`${name} was not removed: ${errMessage(e)}`, { cause: e });
	});
}

export type Definition =
	| {
			kind: 'stack';
			name: string;
			dir: string;
			images?: ImagePins;
			/** Journals of 1.51.0: the services that ran. */
			running?: string[];
			/** The containers that ran, by name: each replica on its own. */
			runningContainers?: string[];
	  }
	| {
			kind: 'container';
			name: string;
			spec: ContainerCreateInput;
			imageId?: string;
			imageRef?: string;
			running?: boolean;
	  };
/** What the Docker steps need of a restore: also what the panel's start has. */
export type DockerCtx = Pick<RestoreContext, 'a' | 'emit'>;

/** The copy of the volumes and folders of a source: its snapshot that is no dump. */
export const filesOf = (snapshots: readonly ResticSnapshot[], source: DockerSource) =>
	snapshots.find(
		(s) => s.tags.includes(sourceTag(source)) && !s.tags.some((t) => t.startsWith('service:'))
	);

/**
 * The stack's file with the images its old containers ran (before: a create from it, then an `up`
 * from the stack's own file, saw another config and made the containers again from the tag). Kept
 * beside the stack's file: that one is never changed, so a cut leaves nothing to put back.
 */
export const oldImagesFile = (images: ImagePins): string => {
	// the same name when the journal is read again, and no name a file of the user has
	const of = createHash('sha256').update(JSON.stringify(images, Object.keys(images).sort()));
	return `.atc-old-images-${of.digest('hex').slice(0, 16)}.yaml`;
};
export const fileOf = (d: { images?: ImagePins }) =>
	d.images && Object.keys(d.images).length > 0 ? oldImagesFile(d.images) : STACK_FILE;
export const compose = (
	ctx: DockerCtx,
	d: { name: string; dir: string; images?: ImagePins },
	verb: 'up' | 'create' | 'down'
) =>
	ctx.a.call(
		'docker.compose',
		{
			project: d.name,
			dir: d.dir,
			// down finds the containers by their project, whatever file they were made from
			file: verb === 'down' ? STACK_FILE : fileOf(d),
			verb,
			removeVolumes: false
		},
		{
			// a large image may take longer than any limit; silence is what tells that it hangs
			idleMs: STACK_IDLE_MS,
			onEvent: (_e, data) => ctx.emit(String((data as { line?: string }).line ?? ''))
		}
	);
export async function create(ctx: DockerCtx, d: Definition): Promise<void> {
	if (d.kind === 'stack') return void (await compose(ctx, d, 'create'));
	for (const name of new Set(['atc', ...d.spec.networks]))
		await ctx.a.call('docker.network.ensure', { name }, { timeoutMs: 60_000 });
	await pullWithProgress(ctx.a, d.spec.image, ctx.emit);
	await placeContainer(d.spec, false, ctx.a);
}

export const errorText = (e: unknown) => errMessage(e);

export const start = (ctx: DockerCtx, name: string) =>
	ctx.a.call(
		'docker.container.action',
		{ id: name, action: 'start', timeoutSec: 30 },
		{ timeoutMs: 120_000 }
	);
export const up = (ctx: DockerCtx, d: Definition) =>
	d.kind === 'stack' ? compose(ctx, d, 'up') : start(ctx, d.name);

export const down = (ctx: DockerCtx, d: Definition) =>
	d.kind === 'stack' ? compose(ctx, d, 'down') : takeAway(ctx, d.name);
