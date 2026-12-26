// Settings files only root writes, and the way back when what was written is refused.
import { readFile, rm } from 'node:fs/promises';
import { cleanup } from './cancel.ts';
import { writeDurable } from './os/system-file.ts';
import { undoAll } from './undone.ts';

/**
 * Puts a settings file of the system in place to be tried, and gives the way back to what was there
 * before (no file, when there was none). Whoever tries it calls that when the service refuses the
 * file or does not come up with it: the service runs on with the old settings then, and a file on
 * disk that says otherwise would be what its next start reads.
 */
export async function writeOnTrial(
	path: string,
	content: string
): Promise<{ previous: string | null; restore: () => Promise<void> }> {
	const previous = await readFile(path, 'utf8').catch(() => null);
	await writeRootFile(path, content);
	return {
		previous,
		restore: () => (previous === null ? rm(path, { force: true }) : writeRootFile(path, previous))
	};
}

/**
 * The checks of a settings file on trial. Whatever ends them (a refusal, their time limit, a
 * cancelled operation), the file of before comes back: left on disk, settings nobody had tried
 * would have been the ones of the next start. Under `cleanup`: a cancelled operation starts no
 * command and no write any more.
 */
export async function orTakenBack<T>(
	path: string,
	restore: () => Promise<void>,
	checks: () => Promise<T>
): Promise<T> {
	try {
		return await checks();
	} catch (e) {
		throw await cleanup(() => undoAll(e, [{ what: path, run: restore }]));
	}
}

export async function writeRootFile(path: string, content: string, mode = 0o644): Promise<void> {
	await writeDurable(path, content, { mode });
}
