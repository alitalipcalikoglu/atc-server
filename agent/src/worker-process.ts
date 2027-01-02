// Starts the background workers (worker.ts) and runs whole operations in a process of their own.
// Copying in this process would share its few file threads: one dead network disk could then stop
// every other request. The same bundle is started again with `--worker <op>` instead.
import type { OpName } from '../../src/lib/shared/agent/ops.ts';
import { clearAccountEnvs } from './account-env.ts';
import { exec } from './exec.ts';
import { log } from './log.ts';
import { daemonReload, putUnitFiles, showUnit } from './os/units.ts';
import { sweepRunFolders } from './run-sweep.ts';
import { endLeftovers, knownMarks, leftoverSteps, workerMark } from './worker-leftovers.ts';
import {
	enableWorkers,
	holdWorkers,
	hideProcesses,
	OWN_PROCESSES,
	keepArguments,
	markWorkers,
	sliceFile,
	TASK_SLICE,
	WORKER_SLICE,
	workerCommand
} from './worker.ts';
import { setTimeout as delay } from 'node:timers/promises';

/** Operations that move data inside Node instead of a child command. */
export const WORKER_OPS: ReadonlySet<OpName> = new Set<OpName>([
	'fs.chmodTree',
	'fs.transfer',
	'sqlite.copies',
	'sqlite.putBack'
]);

const SLICE_DIR = '/run/systemd/system';

/** The slices and what each is for (its description). */
const SLICES: readonly (readonly [string, string])[] = [
	[WORKER_SLICE, 'background work'],
	[TASK_SLICE, 'scheduled tasks']
];

/** Arguments must reach a worker as they are: `${…}` belongs to the script, not to systemd-run. */
export async function chooseExpansion(): Promise<void> {
	const literal = 'a${ATC_PROBE#b}c$ATC_PROBE';
	const arrives = async (option: readonly string[]): Promise<boolean> => {
		keepArguments(option);
		const probe = workerCommand('printf', ['%s', literal]);
		return (await exec(probe.cmd, probe.args, { timeoutMs: 20_000 })).stdout === literal;
	};
	// before 254 the option is unknown and nothing is replaced
	if (await arrives(['--expand-environment=no']).catch(() => false)) return;
	if (!(await arrives([]))) throw new Error('systemd-run changes the arguments it is given');
}

/** How long the start of the agent waits for the old workers before it takes requests without them. */
export const LEFTOVER_WAIT_MS = 15_000;

const RETRY_MS = 5 * 60_000;

/** What systemd says the slice may use: bytes, or `infinity` without a limit. */
const sliceLimit = async (): Promise<string> =>
	(await showUnit(WORKER_SLICE, 'MemoryMax')).MemoryMax ?? '';

/** Whether that answer names a limit. */
export const hasMemoryMax = (out: string): boolean => /^[1-9]\d*$/.test(out);

/** Limits for heavy work; without them it goes on at the lowest priority and they are tried again. */
export async function startWorkers(
	retryMs = RETRY_MS,
	limitOf: () => Promise<string> = sliceLimit
): Promise<void> {
	try {
		await chooseExpansion();
		// A scope in the slice is limited only when systemd has the limit of the slice: its file
		// may not have been written, or systemd not have read it. The panel was told "limited" all
		// the same. Asked of systemd itself, and read once more when it is not
		// there: a file written at an earlier start that systemd never loaded is found here.
		if (!hasMemoryMax(await limitOf())) {
			await daemonReload();
			if (!hasMemoryMax(await limitOf()))
				throw new Error(`systemd has no memory limit for ${WORKER_SLICE}`);
		}
		enableWorkers('scope');
	} catch (err) {
		// stopping all heavy work would stop the backups too: the panel tells the admin instead
		log.error({ err }, 'heavy work has no memory limit');
		enableWorkers('nice');
		setTimeout(() => void startWorkers(retryMs, limitOf), retryMs).unref();
	}
}

/** Writes the slice and clears it; called once before the agent takes requests. */
export async function prepareWorkers(): Promise<void> {
	if (process.getuid?.() !== 0) return;
	holdWorkers(true);
	try {
		await putUnitFiles(
			Object.fromEntries(
				[...SLICES].map(([slice, what]) => [`${SLICE_DIR}/${slice}`, sliceFile(what)])
			)
		);
	} catch (err) {
		log.error({ err }, 'the slice of the background workers could not be written');
	}
	markWorkers(await workerMark());
	const [own = '', ...rest] = [...OWN_PROCESSES, 'true'];
	hideProcesses(
		await exec(own, rest, { timeoutMs: 10_000 }).then(
			() => true,
			(err: unknown) => {
				log.warn({ err }, 'the steps of a deploy see the processes of other accounts');
				return false;
			}
		)
	);
	await clearAccountEnvs();
	const free = endLeftovers(leftoverSteps(await knownMarks()))
		// nobody reads a password from them any more (run-sweep.ts)
		.then(() => sweepRunFolders())
		.then(
			(folders) =>
				folders.length > 0 && log.info({ folders }, 'work folders of the previous agent removed'),
			(err: unknown) => log.error({ err }, 'work folders of the previous agent not removed')
		)
		.then(() => startWorkers())
		.then(() => holdWorkers(false));
	// light requests are not kept waiting for a worker that will not end
	await Promise.race([free, delay(LEFTOVER_WAIT_MS, undefined, { ref: false })]);
}
