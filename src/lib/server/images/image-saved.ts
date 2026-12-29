// The image of an app built here, saved with its data: what a restore starts is then the very image
// that ran, whatever became of the repository, the registries and the packages since.
import { and, eq } from 'drizzle-orm';
import type { AgentLike } from '#lib/server/agent/client.js';
import { type Db } from '#lib/server/db/index.js';
import { CONTENT_TAG_PREFIX, IMAGE_TAG, RELEASE_TAG_PREFIX } from '#lib/backups.js';
import { imageApp, stack } from '#lib/server/db/schema.js';
import { readCompose } from '#lib/server/docker/stacks.js';
import { imageIn, withImage } from '#lib/server/images/image-apps.js';
import { contentHere, keptImages, nextImage } from '#lib/server/images/image-releases.js';
import { errMessage } from '#lib/shared/error-message.js';

/** What the image is called inside its snapshot. */
export const SAVED_IMAGE = 'docker/image.tar';

/** The image to save with this stack; null when it is not asked for. */
export async function imageToSave(name: string, db: Db, agent: AgentLike): Promise<string | null> {
	const asked = db
		.select({ row: stack })
		.from(imageApp)
		.innerJoin(stack, eq(stack.name, imageApp.stack))
		.where(and(eq(imageApp.stack, name), eq(imageApp.saveImage, true)))
		.get();
	return asked ? imageIn(name, await readCompose(asked.row, agent)) : null;
}

/** What its snapshot is marked with: that it is an image, which release, and what is in it. */
export async function imageMarks(image: string, agent: AgentLike): Promise<string[]> {
	const content = await contentHere(image, agent).catch(() => null);
	const release = RELEASE_TAG_PREFIX + image.slice(image.lastIndexOf(':') + 1);
	return [IMAGE_TAG, release, ...(content ? [CONTENT_TAG_PREFIX + content] : [])];
}

/**
 * Brings the image the compose file of a backup names out of that backup. An image that is here under
 * its name counts only when it is the same one: another may have been given the name since, and the
 * data of the backup would be opened by code it was never used with. That one keeps its name; the one
 * of the backup gets another, and the file that names it comes back (null: the file stays as it is).
 * One that does not come is no end of the restore: it is made again from its commit then, under the
 * rules of `bringImage`.
 */
export async function loadSaved(
	name: string,
	compose: string,
	o: {
		agent: AgentLike;
		emit: (line: string) => void;
		file: string;
		/** What the image was when it was saved; null in a backup of before that was written down. */
		content: string | null;
		/** Writes the image of the backup to `file`. */
		dump: () => Promise<unknown>;
	}
): Promise<string | null> {
	const { agent, emit, file, content } = o;
	const tag = imageIn(name, compose);
	if (!tag) return null;
	const here = (await keptImages(name, agent)).includes(tag);
	if (here && content !== null && (await contentHere(tag, agent)) === content) return null;
	emit(
		here
			? `-- ${tag} on this server is held against the one in the backup`
			: `-- ${tag} is not on this server: brought from the backup`
	);
	try {
		await o.dump();
		const { image } = await agent.call(
			'docker.image.load',
			{
				path: file,
				tag,
				...(here ? { as: await nextImage(name, tag, agent) } : {}),
				...(content === null ? {} : { content })
			},
			{ timeoutMs: 2 * 60 * 60_000 }
		);
		if (image === tag) return null;
		emit(`-- ${tag} is another image here and stays: the one of the backup is ${image}`);
		return withImage(name, compose, image);
	} catch (e) {
		emit(`-- ${tag} did not come out of the backup: ${errMessage(e)}`);
		return null;
	} finally {
		// as large as the image, and the data is still to come
		await agent.call('fs.delete', { paths: [file], recursive: false }).catch(() => undefined);
	}
}
