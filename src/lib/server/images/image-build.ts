// Making the image of an app from its repository: for a deploy, and again for a compose file whose
// image is not on this server (a backup holds the app and its data, not its images).
import type { AgentLike } from '#lib/server/agent/client.js';
import { deployKeyOf } from '#lib/server/apps/deploy-key.js';
import { CommitGoneError, fetchGit } from '#lib/server/apps/deploy-release.js';
import { makeStepRunner } from '#lib/server/apps/deploy-steps.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import {
	type ImageAppRow,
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
	contentHere,
	keptImages,
	nextImage,
	releaseOf
} from '#lib/server/images/image-releases.js';
import { makeDockerfile } from '#lib/server/apps/dockerfile-made.js';
import { lookInside } from '#lib/server/images/look-inside.js';
import { notify } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import { errMessage } from '#lib/shared/error-message.js';
import * as m from '#lib/paraglide/messages.js';

type Emit = (line: string) => void;

/** The build did not work with the base images of then: gone from their registry, or no BuildKit. */
export class BasesGoneError extends Error {}

/**
 * Writes a Dockerfile where the repository has none and the panel knows how such a project is built;
 * `before`: the one an earlier build of the same commit was given. Undefined: the repository has its own.
 */
async function dockerfileFor(
	o: { context: string; dockerfile: string; folders: readonly string[]; before?: string },
	{
		agent,
		user,
		emit,
		signal
	}: { agent: AgentLike; user: string; emit: Emit; signal?: AbortSignal }
): Promise<string | undefined> {
	const path = `${o.context}/${o.dockerfile}`;
	const put = async (content: string) => {
		await agent.call('fs.write', {
			...{ path, content, encoding: 'utf8', createOnly: true, mode: 0o644 }
		});
		return content;
	};
	if (o.before !== undefined) return put(o.before);
	// one that was asked for by another name has to be there
	if (o.dockerfile !== 'Dockerfile') return undefined;
	const inside = await lookInside(o.context, user, agent, signal);
	if (inside.list.has(o.dockerfile)) return undefined;
	const made = makeDockerfile(inside, o.folders);
	if (!made) throw new Error(m.images_error_no_dockerfile());
	emit(`-- no Dockerfile in the repository, made one for ${made.about}:`);
	for (const line of made.text.trimEnd().split('\n')) emit(`   ${line}`);
	return put(made.text);
}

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
		const written = await dockerfileFor(
			{ context, dockerfile, folders: saved.volumes, before: of?.written },
			{ agent, user, emit, signal }
		);
		emit(`-- build ${dockerfile}`);
		const pins = of?.bases && Object.keys(of.bases).length ? of.bases : undefined;
		const { bases } = await agent
			.call(
				'docker.image.build',
				{ context, dockerfile, tag, pull: true, ...(pins ? { bases: pins } : {}) },
				{
					idleMs: 16 * 60_000,
					signal,
					onEvent: (e, data) => e === 'log' && emit((data as { line: string }).line)
				}
			)
			.catch((e: unknown) => {
				if (!pins || signal?.aborted) throw e;
				throw new BasesGoneError(errMessage(e), { cause: e });
			});
		return { commit: made, dockerfile, folder, bases, written };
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
 * Makes the image a compose file names when it is not on this server, from the very commit and base
 * images it was made from: a newer one would open the data of the backup with code the backup never
 * ran. Where one of them cannot be had nothing is made, unless `newer` allows what there is now.
 * Whatever is not known to be the same gets a name of its own, and the file that names it and says
 * what it was made from comes back; so too an image whose base images were never written down, which
 * needs no leave (its commit is the same). Null: the image the file names is there.
 *
 * `content`: what the image was that the data was used with. Another one under its name counts when
 * this server made it from the same commit; one of an unknown origin stays, and is not started.
 */
export async function bringImage(
	row: ImageAppRow,
	compose: string,
	o: {
		agent: AgentLike;
		emit: Emit;
		signal?: AbortSignal;
		newer?: boolean;
		content?: string | null;
	}
): Promise<string | null> {
	const { agent, emit, signal } = o;
	const name = row.stack;
	const tag = imageIn(name, compose);
	if (!tag) return null;
	const releaseDir = releaseOf(name, tag);
	const db = getDb();
	const notes = notesIn(compose);
	const madeHere = commitOfRelease(name, releaseDir, db);
	const commit = notes?.commit ?? madeHere;
	const here = (await keptImages(name, agent)).includes(tag);
	if (here) {
		if (!o.content || (await contentHere(tag, agent)) === o.content) return null;
		if (madeHere !== null && madeHere === commit) {
			emit(`-- ${tag} was made again from ${commit} since the backup: not the same to the byte`);
			return null;
		}
		emit(`-- ${tag} is another image here than the one of the backup`);
	}
	if (!commit && !o.newer) throw new Error(m.images_error_commit_unknown({ name }));
	const source = imageSource(row);
	const own = source.publicKey && !source.accountId;
	const account = await prepareHome(name, agent);
	// the private half of the key stayed on the other server
	const key = own ? await deployKeyOf(agent, account.name, account.home) : null;
	const work = { agent, db, emit, signal };
	/** Never under the name of the old one: it would pass for the image of that commit from then on. */
	const standIn = async (of?: Partial<Made>): Promise<string> => {
		const image = await nextImage(name, tag, agent);
		const dir = releaseOf(name, image);
		const on = of?.bases ? '' : ' on the base images of now';
		const from = of ? `${of.commit}${on}` : 'the newest commit';
		emit(`-- ${image} is made from ${from} in the place of ${tag}`);
		const made = await buildImage(row, dir, image, { ...work, of });
		notify(
			'deploy.recovery',
			{
				key: `stack:${name}`,
				severity: 'warning',
				title: say('image_other', { name }),
				body: say(!of ? 'image_other_commit' : of.bases ? 'image_other_same' : 'image_other_bases')
			},
			{ db }
		);
		return withImage(name, compose, image, made);
	};
	try {
		if (!commit) return await standIn();
		// from before they were written down, or made by a builder that does not tell
		if (!notes?.bases) return await standIn({ ...notes, commit });
		if (!here) emit(`-- ${tag} is not on this server: made again from ${commit}`);
		const again = here
			? standIn({ ...notes, commit })
			: buildImage(row, releaseDir, tag, { ...work, of: { ...notes, commit } }).then(() => null);
		return await again.catch((e: unknown) => {
			const bases = e instanceof BasesGoneError;
			if (!bases && !(e instanceof CommitGoneError)) throw e;
			const error = errMessage(e);
			if (!o.newer)
				throw new Error(
					bases
						? m.images_error_bases_gone({ name, error })
						: m.images_error_commit_gone({ name, commit }),
					{ cause: e }
				);
			emit(`-- ${error}`);
			return standIn(bases ? { ...notes, commit, bases: undefined } : undefined);
		});
	} catch (e) {
		if (key === null || key === source.publicKey) throw e;
		throw new Error(m.images_error_new_key({ error: errMessage(e), key }), { cause: e });
	}
}
