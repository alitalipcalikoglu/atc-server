// The image of an app built here, saved with its data: what a restore starts is then the very image
// that ran, whatever became of the repository, the registries and the packages since.
import { and, eq } from 'drizzle-orm';
import type { AgentLike } from '#lib/server/agent/client.js';
import { type Db } from '#lib/server/db/index.js';
import { imageApp, stack } from '#lib/server/db/schema.js';
import { readCompose } from '#lib/server/docker/stacks.js';
import { imageIn } from '#lib/server/images/image-apps.js';
import { keptImages } from '#lib/server/images/image-releases.js';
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

/**
 * Brings the image the compose file of a backup names out of that backup. One that does not come is
 * no end of the restore: it is made again from its commit then, under the rules of `bringImage`.
 */
export async function loadSaved(
	name: string,
	compose: string,
	o: {
		agent: AgentLike;
		emit: (line: string) => void;
		file: string;
		/** Writes the image of the backup to `file`. */
		dump: () => Promise<unknown>;
	}
): Promise<void> {
	const { agent, emit, file } = o;
	const tag = imageIn(name, compose);
	if (!tag || (await keptImages(name, agent)).includes(tag)) return;
	emit(`-- ${tag} is not on this server: brought from the backup`);
	try {
		await o.dump();
		await agent.call('docker.image.load', { path: file, tag }, { timeoutMs: 2 * 60 * 60_000 });
	} catch (e) {
		emit(`-- ${tag} did not come out of the backup: ${errMessage(e)}`);
	} finally {
		// as large as the image, and the data is still to come
		await agent.call('fs.delete', { paths: [file], recursive: false }).catch(() => undefined);
	}
}
