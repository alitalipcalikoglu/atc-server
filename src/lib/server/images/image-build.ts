// Making the image of an app from its repository: for a deploy, and again for a compose file whose
// image is not on this server (a backup holds the app and its data, not its images).
import type { AgentLike } from '#lib/server/agent/client.js';
import { deployKeyOf } from '#lib/server/apps/deploy-key.js';
import { CommitGoneError, fetchGit } from '#lib/server/apps/deploy-release.js';
import { makeStepRunner } from '#lib/server/apps/deploy-steps.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import {
	type ImageAppRow,
	imageIn,
	imageSettings,
	imageSource,
	mirrorId,
	notesIn,
	prepareHome
} from '#lib/server/images/image-apps.js';
import { commitOfRelease, keptImages, releaseOf } from '#lib/server/images/image-releases.js';
import { errMessage } from '#lib/shared/error-message.js';
import * as m from '#lib/paraglide/messages.js';

type Emit = (line: string) => void;

/** Fetches the repository and makes the image `tag`, of `commit` or else of the newest one; the folder is removed whatever happens. */
export async function buildImage(
	row: ImageAppRow,
	releaseDir: string,
	tag: string,
	o: { agent: AgentLike; db: Db; emit: Emit; signal?: AbortSignal; commit?: string },
	onCommit: (commit: string | null) => void
): Promise<void> {
	const { agent, db, emit, signal, commit } = o;
	const settings = imageSettings(row);
	const { name: user, home: dir } = await prepareHome(row.stack, agent);
	const runSteps = makeStepRunner({ agent, user, dir, emit, signal });
	try {
		const work = { agent, db, emit, signal, runSteps, commit };
		const from = { id: mirrorId(row.stack), user, dir };
		await fetchGit(imageSource(row), from, releaseDir, work, onCommit);
		const context = settings.folder ? `${releaseDir}/${settings.folder}` : releaseDir;
		const { paths } = await agent
			.call('fs.realpath', { paths: [releaseDir, context] })
			.catch(() => ({ paths: [] as (string | null)[] }));
		// a link on the way there would hand another folder of the server to the build
		if (!paths[0] || paths[1] !== context.replace(releaseDir, paths[0]))
			throw new Error(m.sites_error_folder_missing({ folder: settings.folder }));
		// what git keeps for itself is no part of the app, and would end up in the image with it
		await agent
			.call('fs.delete', { paths: [`${releaseDir}/.git`], recursive: true }, { timeoutMs: 300_000 })
			.catch(() => undefined);
		emit(`-- build ${settings.dockerfile}`);
		await agent.call(
			'docker.image.build',
			{ context, dockerfile: settings.dockerfile, tag, pull: true },
			{
				idleMs: 16 * 60_000,
				signal,
				onEvent: (e, data) => e === 'log' && emit((data as { line: string }).line)
			}
		);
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
 * the newest one.
 */
export async function bringImage(
	row: ImageAppRow,
	compose: string,
	o: { agent: AgentLike; emit: Emit; signal?: AbortSignal; newer?: boolean }
): Promise<void> {
	const { agent, emit, signal } = o;
	const name = row.stack;
	const tag = imageIn(name, compose);
	if (!tag || (await keptImages(name, agent)).includes(tag)) return;
	const releaseDir = releaseOf(name, tag);
	const db = getDb();
	const commit = notesIn(compose)?.commit ?? commitOfRelease(name, releaseDir, db);
	if (!commit && !o.newer) throw new Error(m.images_error_commit_unknown({ name }));
	const source = imageSource(row);
	const own = source.publicKey && !source.accountId;
	const account = await prepareHome(name, agent);
	// the private half of the key stayed on the other server
	const key = own ? await deployKeyOf(agent, account.name, account.home) : null;
	const make = (of?: string): Promise<void> => {
		emit(`-- ${tag} is not on this server: made again from ${of ?? 'the newest commit'}`);
		const work = { agent, db, emit, signal, commit: of };
		return buildImage(row, releaseDir, tag, work, () => undefined);
	};
	try {
		await make(commit ?? undefined).catch((e: unknown) => {
			if (!(e instanceof CommitGoneError)) throw e;
			if (!o.newer)
				throw new Error(m.images_error_commit_gone({ name, commit: commit ?? '' }), { cause: e });
			emit(`-- ${errMessage(e)}`);
			return make();
		});
	} catch (e) {
		if (key === null || key === source.publicKey) throw e;
		throw new Error(m.images_error_new_key({ error: errMessage(e), key }), { cause: e });
	}
}
