// A restart is a stop and a start. What ends in between leaves the thing stopped, and Docker starts
// nothing at the next boot that somebody stopped. A cancel (the panel's patience ended, its
// connection went) still gets the start, under a signal of its own; for the end of the agent itself
// a note lies on the disk from before the stop until after the start, and the next start of the
// agent does what it names. Audit 2027-01-01.
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { cleanup } from './cancel.ts';
import { log } from './log.ts';

const notes = () => process.env.ATC_RESTART_NOTES ?? '/var/cache/atc-server/half-restart';

/** `dir`: the folder of a stack. */
export type Restarted = { kind: 'container' | 'stack'; id: string; dir?: string };
type Start = (what: Restarted) => Promise<void>;
const starts = new Map<Restarted['kind'], Start>();
/** Says how one that was left stopped is started. */
export const onHalfRestart = (kind: Restarted['kind'], start: Start): void =>
	void starts.set(kind, start);

/**
 * Stops and starts. Once the stop was asked for, the start follows, whatever became of the stop: a
 * cancelled one is carried through by the engine. `ms`: how long the start may take then. The
 * failure of the stop is still the one that is told.
 */
export async function startedAgain(
	what: Restarted,
	stop: () => Promise<unknown>,
	start: () => Promise<unknown>,
	ms: number
): Promise<void> {
	const file = join(notes(), randomUUID());
	await mkdir(notes(), { recursive: true, mode: 0o700 })
		.then(() => writeFile(file, JSON.stringify({ ...what, at: Date.now() }), { mode: 0o600 }))
		.catch((err: unknown) => log.warn({ err, ...what }, 'restart not noted'));
	try {
		const failed = await stop().then(
			() => null,
			(err: unknown) => ({ err })
		);
		const begun = cleanup(start, ms);
		if (failed) {
			await begun.catch((err: unknown) =>
				log.error({ err, ...what }, 'not started after its stop')
			);
			throw failed.err;
		}
		await begun;
	} finally {
		await rm(file, { force: true }).catch(() => undefined);
	}
}

/**
 * Somebody stopped or removed it since: its cut restart is not ended by a start any more. `names`:
 * all it goes by, as the restart may have been asked for by another; asked only when there is a note.
 */
export async function restartNotWanted(
	kind: Restarted['kind'],
	names: () => Promise<readonly string[]>
): Promise<void> {
	const left = await readdir(notes()).catch(() => [] as string[]);
	if (left.length === 0) return;
	const known = await names();
	for (const name of left) {
		const file = join(notes(), name);
		const note = await readFile(file, 'utf8')
			.then((text) => JSON.parse(text) as Restarted)
			.catch(() => null);
		if (note?.kind === kind && known.includes(note.id)) await rm(file, { force: true });
	}
}

/** A note older than this says nothing of what the administrator wants by now. */
const NOTE_KEPT_MS = 24 * 3_600_000;
const WAITS_MS = [0, 5_000, 15_000, 60_000, 180_000];

/** Agent start: what was stopped for a restart that never came to its start. Docker may come later. */
export async function endHalfRestarts(waits: readonly number[] = WAITS_MS): Promise<string[]> {
	const done: string[] = [];
	// those of before this start; a restart that begins meanwhile has its own hands
	let left = await readdir(notes()).catch(() => [] as string[]);
	for (const ms of waits) {
		if (left.length === 0) break;
		await sleep(ms, undefined, { ref: false });
		const again: string[] = [];
		for (const name of left) {
			const file = join(notes(), name);
			try {
				const note = JSON.parse(await readFile(file, 'utf8')) as Restarted & { at: number };
				if (Date.now() - note.at <= NOTE_KEPT_MS) {
					await starts.get(note.kind)?.(note);
					done.push(note.id);
				}
			} catch (err) {
				// taken away (`restartNotWanted`), or cut off while it was written: nothing had been
				// stopped yet
				if (!(err instanceof SyntaxError) && existsSync(file)) {
					log.warn({ err }, 'a cut restart could not be ended yet');
					again.push(name);
					continue;
				}
			}
			await rm(file, { force: true }).catch(() => undefined);
		}
		left = again;
	}
	// refused or gone: told above, and not tried at every start from now on
	for (const name of left) await rm(join(notes(), name), { force: true }).catch(() => undefined);
	return done;
}
