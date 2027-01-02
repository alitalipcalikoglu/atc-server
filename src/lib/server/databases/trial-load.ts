// Loads a dump into a database made for it and thrown away afterwards. That a dump is not empty and
// its packs are whole does not say that it loads; only a load does. Nothing in use is touched: the
// server is a container of its own, without a port, on a volume of its own.
import { randomBytes } from 'node:crypto';
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { encryptSecret } from '#lib/server/crypto.js';
import { answers, createContainerOf, dataPathIn } from '#lib/server/databases/containers.js';
import { engineOf } from '#lib/server/databases/engines/index.js';
import { restoreDatabase } from '#lib/server/databases/load.js';
import { secretsOf } from '#lib/server/databases/rows.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';
import { follow } from '#lib/server/platform/jobs.js';
import { TRIAL_LABEL } from '#lib/shared/trial-label.js';
import { errMessage } from '#lib/shared/error-message.js';

/** Enough for a load, and never what the server needs for its own databases. */
const TRIAL_MEMORY_MB = 512;

/** The server could not be made; that says nothing of the dump. */
export class TrialNotPossible extends Error {}

/** Whether a dump of this engine can be tried: a key/value store reads its file only at a start. */
export const canTry = (row: DatabaseRow): boolean =>
	engineOf(row).load(row, secretsOf(row)) !== null;

async function remove(a: AgentLike, name: string): Promise<void> {
	await a
		.call(
			'docker.container.action',
			{ id: name, action: 'remove', timeoutSec: 10 },
			{ timeoutMs: 120_000 }
		)
		.catch(() => undefined);
	await a.call('docker.volume.remove', { name }, { timeoutMs: 60_000 }).catch(() => undefined);
}

/** Removes what a trial left when the panel ended in the middle of it. */
export async function sweepTrials(a: AgentLike = agent): Promise<number> {
	const { containers } = await a.call(
		'docker.containers',
		{ all: true, managed: false },
		{ timeoutMs: 20_000 }
	);
	const left = containers.filter((c) => c.labels[TRIAL_LABEL]);
	for (const c of left) await remove(a, c.name);
	return left.length;
}

/**
 * Loads the file at `path`, a dump of the database `of`, and throws when it does not load.
 * `TrialNotPossible`: no server to try it on could be made.
 */
export async function tryLoad(
	of: DatabaseRow,
	path: string,
	{ a = agent, emit, waitMs }: { a?: AgentLike; emit: (line: string) => void; waitMs?: number }
): Promise<void> {
	await sweepTrials(a).catch(() => 0);
	const name = `atc-trial-${randomBytes(4).toString('hex')}`;
	const row: DatabaseRow = {
		...of,
		id: name,
		name,
		containerName: name,
		volume: name,
		port: null,
		rewindDays: null,
		memoryMb: Math.min(of.memoryMb ?? TRIAL_MEMORY_MB, TRIAL_MEMORY_MB),
		passwordEnc: encryptSecret(randomBytes(18).toString('hex')),
		rootPasswordEnc: of.rootPasswordEnc && encryptSecret(randomBytes(18).toString('hex'))
	};
	try {
		try {
			await createContainerOf(a, row, secretsOf(row), await dataPathIn(a, row), {
				labels: { [TRIAL_LABEL]: of.id }
			});
			if (!(await answers(row, a, waitMs))) throw new Error('it does not answer');
		} catch (e) {
			throw new TrialNotPossible(errMessage(e), { cause: e });
		}
		const dump = {
			id: 0,
			databaseId: name,
			path,
			size: 0,
			status: 'ok' as const,
			error: null,
			createdAt: '',
			finishedAt: null
		};
		await follow(restoreDatabase(row, dump, { agent: a, scratch: true }), emit);
	} finally {
		await remove(a, name);
	}
}
