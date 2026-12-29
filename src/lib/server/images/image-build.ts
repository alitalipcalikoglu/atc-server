// Making the image of an app from its repository: for a deploy, and again for a compose file whose
// image is not on this server (a backup holds the app and its data, not its images).
import type { AgentLike } from '#lib/server/agent/client.js';
import { deployKeyOf } from '#lib/server/apps/deploy-key.js';
import { CommitGoneError, fetchGit, nextReleaseName } from '#lib/server/apps/deploy-release.js';
import { makeStepRunner } from '#lib/server/apps/deploy-steps.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import {
	type ImageAppRow,
	imageHome,
	type Made,
	imageIn,
	imageSettings,
	imageSource,
	mirrorId,
	notesIn,
	prepareHome,
	withImage
} from '#lib/server/images/image-apps.js';
import {
	commitOfRelease,
	imageOf,
	keptImages,
	releaseOf
} from '#lib/server/images/image-releases.js';
import { errMessage } from '#lib/shared/error-message.js';
import * as m from '#lib/paraglide/messages.js';

type Emit = (line: string) => void;

/** Fetches the repository and makes the image `tag`, of `commit` or else of the newest one; the folder is removed whatever happens. */
export async function buildImage(
	row: ImageAppRow,
	releaseDir: string,
	tag: string,
	o: { agent: AgentLike; db: Db; emit: Emit; signal?: AbortSignal; of?: Partial<Made> },
	onCommit: (commit: string | null) => void = () => undefined
): Promise<Made> {
	const { agent, db, emit, signal, of } = o;
	const commit = of?.commit ?? undefined;
	const saved = imageSettings(row);
	const { dockerfile, folder } = {
		dockerfile: of?.dockerfile ?? saved.dockerfile,
		folder: of?.folder ?? saved.folder
	};
	let made: string | null = null;
	const { name: user, home: dir } = await prepareHome(row.stack, agent);
	const runSteps = makeStepRunner({ agent, user, dir, emit, signal });
	try {
		const work = { agent, db, emit, signal, runSteps, commit };
		const from = { id: mirrorId(row.stack), user, dir };
		await fetchGit(imageSource(row), from, releaseDir, work, (c) => {
			made = c;
			onCommit(c);
		});
		const context = folder ? `${releaseDir}/${folder}` : releaseDir;
		const { paths } = await agent
			.call('fs.realpath', { paths: [releaseDir, context] })
			.catch(() => ({ paths: [] as (string | null)[] }));
		// a link on the way there would hand another folder of the server to the build
		if (!paths[0] || paths[1] !== context.replace(releaseDir, paths[0]))
			throw new Error(m.sites_error_folder_missing({ folder }));
		// what git keeps for itself is no part of the app, and would end up in the image with it
		await agent
			.call('fs.delete', { paths: [`${releaseDir}/.git`], recursive: true }, { timeoutMs: 300_000 })
			.catch(() => undefined);
		emit(`-- build ${dockerfile}`);
		const build = (bases?: Made['bases']) =>
			agent.call(
				'docker.image.build',
				{ context, dockerfile, tag, pull: true, ...(bases ? { bases } : {}) },
				{
					idleMs: 16 * 60_000,
					signal,
					onEvent: (e, data) => e === 'log' && emit((data as { line: string }).line)
				}
			);
		const pins = of?.bases && Object.keys(of.bases).length ? of.bases : undefined;
		const { bases } = await build(pins).catch((e: unknown) => {
			if (!pins || signal?.aborted) throw e;
			emit(`!! ${errMessage(e)}`);
			emit('-- not with the base images of then: once more with those their names stand for now');
			return build();
		});
		return { commit: made, dockerfile, folder, bases };
	} finally {
		await agent
			.call(
				'fs.delete',
				{ paths: [releaseDir], recursive: true, below: dir },
				{ timeoutMs: 300_000 }
			)
			.catch(() => undefined);
	}
}

/**
 * Makes the image a compose file names when it is not on this server, from the very commit it was
 * made from: a newer one would open the data of the backup with code the backup never ran. Where
 * that commit is not known or no longer in the repository nothing is made, unless `newer` allows
 * the newest one: that image gets a name of its own, and the file that names it and says what it was
 * made from comes back. Null: the image the file names is there.
 */
export async function bringImage(
	row: ImageAppRow,
	compose: string,
	o: { agent: AgentLike; emit: Emit; signal?: AbortSignal; newer?: boolean }
): Promise<string | null> {
	const { agent, emit, signal } = o;
	const name = row.stack;
	const tag = imageIn(name, compose);
	if (!tag || (await keptImages(name, agent)).includes(tag)) return null;
	const releaseDir = releaseOf(name, tag);
	const db = getDb();
	const notes = notesIn(compose);
	const commit = notes?.commit ?? commitOfRelease(name, releaseDir, db);
	if (!commit && !o.newer) throw new Error(m.images_error_commit_unknown({ name }));
	const source = imageSource(row);
	const own = source.publicKey && !source.accountId;
	const account = await prepareHome(name, agent);
	// the private half of the key stayed on the other server
	const key = own ? await deployKeyOf(agent, account.name, account.home) : null;
	const work = { agent, db, emit, signal };
	/** Never under the name of the old one: it would pass for the image of that commit from then on. */
	const standIn = async (): Promise<string> => {
		const newest = [tag, ...(await keptImages(name, agent))].sort().at(-1)!;
		const dir = `${imageHome(name)}/releases/${nextReleaseName(new Date(), releaseOf(name, newest))}`;
		const image = imageOf(name, dir);
		emit(`-- ${tag} is not on this server: ${image} is made from the newest commit in its place`);
		return withImage(name, compose, image, await buildImage(row, dir, image, work));
	};
	try {
		if (!commit) return await standIn();
		emit(`-- ${tag} is not on this server: made again from ${commit}`);
		return await buildImage(row, releaseDir, tag, { ...work, of: { ...notes, commit } }).then(
			() => null,
			(e: unknown) => {
				if (!(e instanceof CommitGoneError)) throw e;
				if (!o.newer) throw new Error(m.images_error_commit_gone({ name, commit }), { cause: e });
				emit(`-- ${errMessage(e)}`);
				return standIn();
			}
		);
	} catch (e) {
		if (key === null || key === source.publicKey) throw e;
		throw new Error(m.images_error_new_key({ error: errMessage(e), key }), { cause: e });
	}
}
