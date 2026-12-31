// What a change of an installed application does on the server, and the way back it writes down first.
import { agent } from '#lib/server/agent/client.js';
import { listRepos } from '#lib/server/backup/backup-repos.js';
import { runBackup } from '#lib/server/backup/backups.js';
import { type Db } from '#lib/server/db/index.js';
import { type ImagePins, type PinDoubts, stackPins } from '#lib/server/docker/image-pins.js';
import {
	keepPrevious,
	MAX_COMPOSE_BYTES,
	prepareStack,
	readCompose,
	STACK_ENV,
	stackImages,
	stackJob,
	type StackRow,
	updateStack
} from '#lib/server/docker/stacks.js';
import { errMessage } from '#lib/shared/error-message.js';
import { type Job } from '#lib/server/platform/jobs.js';
import { type Answer, pageAnswers } from '#lib/server/store/page-answers.js';
import {
	announceMove,
	moveSites,
	type SiteAnswer,
	siteAnswers,
	type WebMove
} from '#lib/server/store/web-target.js';
import { type InstallRow } from '#lib/server/store/store.js';
import { notThere } from '#lib/shared/agent/protocol.js';
import { type StoreTemplate } from '#lib/store.js';

/** What an update does to the stack on the server; tests put their own in. */
export type UpdateSteps = {
	/** The backup of the stack and the panel's records before anything changes. */
	backup: () => Job;
	/** The compose file and `.env` as they are now. */
	current: () => Promise<{ compose: string; env: string }>;
	/** What the stack's containers run now, by digest; `doubt` is told where that is not all. */
	pins: (doubt?: (d: PinDoubts) => void) => Promise<ImagePins>;
	/**
	 * Judges the new files and brings their images while the stack runs on with the old ones:
	 * nothing has changed when this is given up.
	 */
	prepare: (
		compose: string,
		env: string,
		emit: (line: string) => void,
		signal: AbortSignal
	) => Promise<void>;
	/** Leaves the files that are about to be replaced beside the new ones (`.previous`). */
	keep: (compose: string, env: string) => Promise<void>;
	/** Validates and writes the files. */
	write: (compose: string, env: string) => Promise<void>;
	/**
	 * `update` pulls and recreates; `up` brings the written file up. `within`: the signal of the
	 * update, which can be given up until the containers change.
	 */
	run: (verb: 'update' | 'up', within?: AbortSignal) => Job;
	/** The image of each service of the written file as compose resolves it; null: not known. */
	resolved: () => Promise<Record<string, string | null> | null>;
	/** Whether the page of the app at `web` answers now; null: it has none. Left out: not looked at. */
	answers?: (web: StoreTemplate['web']) => Promise<Answer | null>;
	/** What visitors get through the web server under each address of the app; none: it has none. */
	visit?: () => Promise<SiteAnswer[]>;
	/** Points the sites of the app at the new place of its page, or back at the old one. */
	move?: (move: WebMove, back: boolean) => Promise<void>;
	/** Said before the containers change, and again once the sites are moved or the move is given up. */
	announce?: (move: WebMove, over: boolean) => Promise<void>;
};

export function defaultSteps(row: InstallRow, stackRow: StackRow, db: Db): UpdateSteps {
	const read = (path: string) =>
		agent
			.call('fs.read', { path, maxBytes: MAX_COMPOSE_BYTES }, { timeoutMs: 20_000 })
			.then((r) => r.content);
	return {
		backup: () =>
			runBackup('manual', {
				repoIds: listRepos(db).map((r) => r.id),
				for: 'update',
				stack: row.stack
			}),
		current: async () => ({
			compose: await readCompose(stackRow),
			// only a file that is not there is an empty one: one that could not be read stops the
			// update before anything changes, or the way back would write an empty file over the
			// passwords
			env: await read(`${stackRow.dir}/${STACK_ENV}`).catch((err: unknown) => {
				if (notThere(err)) return '';
				throw new Error(`${STACK_ENV} could not be read: ${errMessage(err)}`, { cause: err });
			})
		}),
		pins: (doubt) => stackPins(row.stack, doubt),
		prepare: (compose, env, emit, signal) => prepareStack(stackRow, compose, env, emit, signal),
		keep: (compose, env) => keepPrevious(stackRow, compose, env),
		write: (compose, env) => updateStack(stackRow, compose, env),
		run: (verb, within) => stackJob(stackRow, verb, { within }),
		resolved: () => stackImages(stackRow),
		answers: (web) => pageAnswers(row.stack, web),
		visit: () => siteAnswers(row.stack, db),
		move: (move, back) => moveSites(row.stack, move, back, db),
		announce: (move, over) => announceMove(row.stack, move, over, db)
	};
}

export const errorText = (e: unknown) => errMessage(e);
