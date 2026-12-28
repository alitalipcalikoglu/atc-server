// Builds, backups, restores, image pulls and big file operations load the disk and the CPU. At most
// HEAVY_JOB_MAX of them run at a time; the next one waits in order, says so in its log, and can be
// stopped while it waits. A job started from inside a heavy one (a store update that backs its stack
// up first) is part of that work and never waits for a slot its parent holds.
import { AsyncLocalStorage } from 'node:async_hooks';
import { JOB_STOPPED } from '#lib/jobs.js';
import * as m from '#lib/paraglide/messages.js';
import { BusyError } from '#lib/server/platform/busy.js';
import { needOpen } from '#lib/server/platform/new-work.js';

/** Too many heavy jobs are already waiting: a new one is refused instead of joining the line. */
export class HeavyQueueFullError extends BusyError {
	constructor() {
		super(m.jobs_heavy_queue_full({ max: HEAVY_QUEUE_MAX }));
		this.name = 'HeavyQueueFullError';
	}
}
export const HEAVY_JOB_MAX = 2;
/** Heavy jobs that may wait for a slot; one more is refused (a burst of webhooks or clicks). */
export const HEAVY_QUEUE_MAX = 16;
const HEAVY_JOB =
	/^(deploy:|backup\.(run|restore|restore-item|check|pull-dump|forget|wipe|repair)\b|db\.(dump|restore|update)\b|app\.script\b|runtime\.install\b|php\.install\b|docker\.(pull|stack|create|recreate)\b|store\.(install|update)\b|files\.(compress|extract|copy|move)\b|apt\.upgrade\b)/;
export const isHeavyJob = (kind: string): boolean => HEAVY_JOB.test(kind);
/** The place a heavy job holds; what it starts is part of it until it ends, and no longer. */
type HeavyPlace = { held: boolean; over: boolean };
const heavyPlace = new AsyncLocalStorage<HeavyPlace>();
const insideHeavy = (): boolean => heavyPlace.getStore()?.over === false;
let heavyRunning = 0;
const heavyWaiting: (() => void)[] = [];
/** Heavy jobs started but not yet in line (they ask for a slot on the next turn). */
let heavyPending = 0;

function heavySlot(emit: (line: string) => void, signal: AbortSignal): Promise<void> {
	// stopped before it got in line: an abort listener added now would never fire
	if (signal.aborted) return Promise.reject(new Error(JOB_STOPPED));
	if (heavyRunning < HEAVY_JOB_MAX) {
		heavyRunning++;
		return Promise.resolve();
	}
	emit(`waiting: ${heavyRunning} other heavy jobs are running`);
	return new Promise((done, fail) => {
		const go = (): void => {
			signal.removeEventListener('abort', stop);
			emit('started');
			done();
		};
		const stop = (): void => {
			const i = heavyWaiting.indexOf(go);
			if (i >= 0) heavyWaiting.splice(i, 1);
			fail(new Error(JOB_STOPPED));
		};
		signal.addEventListener('abort', stop, { once: true });
		heavyWaiting.push(go);
	});
}
/** Heavy jobs running and waiting for a slot (the Server page). */
export const heavyJobs = (): { running: number; waiting: number } => ({
	running: heavyRunning,
	waiting: heavyWaiting.length + heavyPending
});
function freeHeavySlot(): void {
	// the slot passes straight to the next in line
	const next = heavyWaiting.shift();
	if (next) next();
	else heavyRunning = Math.max(0, heavyRunning - 1);
}

/** Runs `run` in a heavy slot when its kind is heavy and it is not part of another heavy job. */
export async function inSlot<T>(
	kind: string,
	emit: (line: string) => void,
	signal: AbortSignal,
	run: () => Promise<T>,
	urgent = false
): Promise<T> {
	const heavy = !urgent && isHeavyJob(kind) && !insideHeavy();
	if (heavy) heavyPending = Math.max(0, heavyPending - 1);
	// stopped before it began (in the turn it was started): the work never starts
	if (signal.aborted) throw new Error(JOB_STOPPED);
	if (!heavy) return run();
	await heavySlot(emit, signal);
	const place: HeavyPlace = { held: true, over: false };
	try {
		// stopped in the same turn the slot came free: the work does not start
		if (signal.aborted) throw new Error(JOB_STOPPED);
		return await heavyPlace.run(place, run);
	} finally {
		// what it started and did not wait for lives on, and asks for a place of its own from here on
		place.over = true;
		if (place.held) freeHeavySlot();
	}
}

/**
 * Waits for another turn (the one of the backups) without a heavy place: a job that only waits
 * loads nothing, and two of them held every deploy back for as long as a backup took. The place is
 * asked for again, in line, once the wait is over.
 */
export async function waitWithoutPlace(
	emit: (line: string) => void,
	signal: AbortSignal,
	wait: () => Promise<unknown>
): Promise<void> {
	const place = heavyPlace.getStore();
	if (!place?.held) return void (await wait());
	place.held = false;
	freeHeavySlot();
	await wait();
	await heavySlot(emit, signal);
	place.held = true;
}

/**
 * Throws what `startJob` would throw for a line that is full, before the caller makes anything a
 * job that cannot start would leave behind.
 */
export function needHeavyPlace(kind: string): void {
	needOpen();
	needRoom(kind);
}
/** A heavy job that is about to be started: counted at once, or a burst in one turn slips past the limit. */
export function noteHeavyJob(kind: string): void {
	if (needRoom(kind)) heavyPending++;
}
function needRoom(kind: string): boolean {
	if (!isHeavyJob(kind) || insideHeavy()) return false;
	if (heavyRunning + heavyWaiting.length + heavyPending >= HEAVY_JOB_MAX + HEAVY_QUEUE_MAX)
		throw new HeavyQueueFullError();
	return true;
}

/** Tests: nothing runs and nothing waits. */
export function resetHeavyJobs(): void {
	heavyRunning = 0;
	heavyPending = 0;
	heavyWaiting.length = 0;
}
