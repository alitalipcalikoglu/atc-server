// What a change of an installed application does on the server, and the way back it writes down first.
import { z } from 'zod';
import { agent } from '#lib/server/agent/client.js';
import { listRepos } from '#lib/server/backup/backup-repos.js';
import { runBackup } from '#lib/server/backup/backups.js';
import { decryptSecret } from '#lib/server/crypto.js';
import { type Db } from '#lib/server/db/index.js';
import { type ImagePins, stackPins } from '#lib/server/docker/image-pins.js';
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
import { type InstallRow } from '#lib/server/store/store.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { type StoreTemplate } from '#lib/store.js';

/** What an update does to the stack on the server; tests put their own in. */
export type UpdateSteps = {
	/** The backup of the stack and the panel's records before anything changes. */
	backup: () => Job;
	/** The compose file and `.env` as they are now. */
	current: () => Promise<{ compose: string; env: string }>;
	/** What the stack's containers run now, by digest. */
	pins: () => Promise<ImagePins>;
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
	/** Whether the web page of the app answers now; null: it has none. Left out: not looked at. */
	answers?: () => Promise<Answer | null>;
};

export function defaultSteps(
	row: InstallRow,
	stackRow: StackRow,
	db: Db,
	web: StoreTemplate['web'] = undefined
): UpdateSteps {
	const read = (path: string) =>
		agent
			.call('fs.read', { path, maxBytes: MAX_COMPOSE_BYTES }, { timeoutMs: 20_000 })
			.then((r) => r.content);
	return {
		backup: () =>
			runBackup('manual', { repoIds: listRepos(db).map((r) => r.id), stack: row.stack }),
		current: async () => ({
			compose: await readCompose(stackRow),
			// only a file that is not there is an empty one: one that could not be read stops the
			// update before anything changes, or the way back would write an empty file over the
			// passwords
			env: await read(`${stackRow.dir}/${STACK_ENV}`).catch((err: unknown) => {
				if (err instanceof AgentError && err.code === 'not_found') return '';
				throw new Error(`${STACK_ENV} could not be read: ${errMessage(err)}`, { cause: err });
			})
		}),
		pins: () => stackPins(row.stack),
		prepare: (compose, env, emit, signal) => prepareStack(stackRow, compose, env, emit, signal),
		keep: (compose, env) => keepPrevious(stackRow, compose, env),
		write: (compose, env) => updateStack(stackRow, compose, env),
		run: (verb, within) => stackJob(stackRow, verb, false, agent, within),
		resolved: () => stackImages(stackRow),
		answers: () => pageAnswers(row.stack, web)
	};
}

export const errorText = (e: unknown) => errMessage(e);

/**
 * What an update that has begun needs to be undone: written to the database before anything
 * changes. In memory only, it was lost with a panel that ended half way; the stack stayed with
 * some services new and some old, and the next try took that half-new state for "the previous
 * one".
 */
const updateJournal = z.object({
	version: z.string(),
	compose: z.string(),
	env: z.string(),
	pins: z.custom<ImagePins>((v) => typeof v === 'object' && v !== null),
	at: z.string(),
	/** The file was edited by hand: what comes back stays known as edited. None: before 1.68.11. */
	edited: z.boolean().optional(),
	/** Another address was being set, not a version: the site before, and the one made for it. */
	address: z.object({ siteId: z.string().nullable(), made: z.string().nullable() }).optional()
});
export type UpdateJournal = z.infer<typeof updateJournal>;
export const journalOf = (row: Pick<InstallRow, 'pendingUpdate'>): UpdateJournal | null =>
	row.pendingUpdate ? updateJournal.parse(JSON.parse(decryptSecret(row.pendingUpdate))) : null;
