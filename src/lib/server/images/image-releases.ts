// The releases of an app built from a Dockerfile: each is an image on this server, and the compose file
// it was started with. Going back means both: an old image with the settings of today may lack a
// variable, a folder or a port it needs.
import { basename } from 'node:path';
import { and, desc, eq, isNotNull } from 'drizzle-orm';
import { z } from 'zod';
import type { AgentLike } from '#lib/server/agent/client.js';
import { nextReleaseName } from '#lib/server/apps/deploy-release.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { deploy } from '#lib/server/db/schema.js';
import { listImages } from '#lib/server/docker/docker.js';
import { getStack, readCompose } from '#lib/server/docker/stacks.js';
import { imageHome, imageIn } from '#lib/server/images/image-apps.js';
import { log } from '#lib/server/log.js';
import { getMaintenance } from '#lib/server/platform/maintenance-settings.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { builtImage } from '#lib/shared/built-image.js';
import { errMessage } from '#lib/shared/error-message.js';

type Emit = (line: string) => void;

/** The release of the last good deploy: its image is what runs. */
export function currentImageRelease(name: string, db: Db = getDb()): string | null {
	return (
		db
			.select({ dir: deploy.releaseDir })
			.from(deploy)
			.where(
				and(eq(deploy.targetKind, 'stack'), eq(deploy.targetId, name), eq(deploy.status, 'ok'))
			)
			.orderBy(desc(deploy.id))
			.get()?.dir ?? null
	);
}
/** The image of a release; its folder gave it the name and goes once the image is made. */
export const imageOf = (name: string, releaseDir: string): string =>
	builtImage(name, basename(releaseDir));

/** The release an image of ours belongs to. */
export const releaseOf = (name: string, tag: string): string =>
	`${imageHome(name)}/releases/${tag.slice(tag.lastIndexOf(':') + 1)}`;
/**
 * The release that runs: the one the compose file names. A restore or a deploy that was taken back
 * may have put another there than the last good deploy, which stands in when the file is not read.
 */
export const runningRelease = (name: string): Promise<string | null> =>
	readCompose(getStack(name)).then(
		(text) => {
			const tag = imageIn(name, text);
			return tag && releaseOf(name, tag);
		},
		() => currentImageRelease(name)
	);

/** The images of this app that are on the server, newest first. */
export async function keptImages(name: string, agent?: AgentLike): Promise<string[]> {
	const { images } = agent ? await agent.call('docker.images', {}) : { images: await listImages() };
	const mine = builtImage(name, '');
	return images
		.flatMap((i) => i.tags)
		.filter((t) => t.startsWith(mine))
		.sort()
		.reverse();
}

/** A name for another image in the place of `tag`: newer than every one that is here. */
export async function nextImage(name: string, tag: string, agent: AgentLike): Promise<string> {
	const newest = [tag, ...(await keptImages(name, agent))].sort().at(-1)!;
	return builtImage(name, nextReleaseName(new Date(), newest.slice(newest.lastIndexOf(':') + 1)));
}
/** What an image on this server is, whatever it is called; null when it is not here. */
export const contentHere = (image: string, agent: AgentLike): Promise<string | null> =>
	agent.call('docker.image.config', { image, local: true }, { timeoutMs: 20_000 }).then(
		(c) => c.content ?? null,
		(e: unknown) => {
			if (e instanceof AgentError && e.code === 'not_found') return null;
			throw e;
		}
	);

/** Removes the images past the newest few; the one that runs and the one before it always stay. */
export async function pruneImages(
	name: string,
	keep: readonly string[],
	{ agent, db, emit }: { agent: AgentLike; db: Db; emit: Emit }
): Promise<void> {
	const kept = await keptImages(name, agent);
	const max = Math.max(1, getMaintenance(db).appReleases);
	for (const tag of kept.filter((t, i) => i >= max && !keep.includes(t))) {
		await agent.call('docker.image.remove', { id: tag }, { timeoutMs: 120_000 }).then(
			() => {
				emit(`-- removed ${tag}`);
				// its settings hold passwords: they go with what they were for
				db.update(deploy)
					.set({ startedWith: null })
					.where(made(name, releaseOf(name, tag)))
					.run();
			},
			(e: unknown) => emit(`-- ${tag} stays: ${errMessage(e)}`)
		);
	}
}

const made = (name: string, releaseDir: string) =>
	and(eq(deploy.targetKind, 'stack'), eq(deploy.targetId, name), eq(deploy.releaseDir, releaseDir));

/** `previous`: the file that was replaced, until the deploy has ended; null: there was none. */
const filesSchema = z.object({ compose: z.string(), previous: z.string().nullable() });
export type ReleaseFiles = z.infer<typeof filesSchema>;
/** Written before the file of the stack is: a panel that stops right after knows what to put back. */
export const sealFiles = (files: ReleaseFiles): string => encryptSecret(JSON.stringify(files));
export function openFiles(sealed: string | null): ReleaseFiles | null {
	if (sealed === null) return null;
	try {
		return filesSchema.parse(JSON.parse(decryptSecret(sealed)));
	} catch (err) {
		log.warn({ err }, 'the compose file kept with a release does not read');
		return null;
	}
}
/** The compose file a release last ran with; null for one of before it was kept. */
export function composeOfRelease(
	name: string,
	releaseDir: string,
	db: Db = getDb()
): string | null {
	const row = db
		.select({ files: deploy.startedWith })
		.from(deploy)
		.where(and(made(name, releaseDir), eq(deploy.status, 'ok'), isNotNull(deploy.startedWith)))
		.orderBy(desc(deploy.id))
		.limit(1)
		.get();
	const compose = openFiles(row?.files ?? null)?.compose ?? null;
	return compose !== null && imageIn(name, compose) === imageOf(name, releaseDir) ? compose : null;
}
/** The commit a release was made from, as its deploy recorded it. */
export const commitOfRelease = (
	name: string,
	releaseDir: string,
	db: Db = getDb()
): string | null =>
	db
		.select({ commit: deploy.commit })
		.from(deploy)
		.where(and(made(name, releaseDir), isNotNull(deploy.commit)))
		.orderBy(desc(deploy.id))
		.limit(1)
		.get()?.commit ?? null;
