// The last line of defence of a process (the panel and the agent share it). Node ends a process on
// a promise that is rejected with nobody handling it, and on an error thrown out of a listener or a
// timer: one mistake on a side path then ended every running backup, deploy and terminal, and left
// a bare stack with no word on what the process was doing (audit 2026-12-23).
//
// A rejected promise is written down and counted, and the process goes on: nothing is left half
// done by it, the work that owned the promise has failed and everything else is untouched. An error
// thrown out of a listener leaves the process in a state nobody can vouch for: it is written down,
// the process closes in order (as on SIGTERM) and ends with a failure, and systemd starts it again.

/** Where the counts live: on the process itself, so that every copy of this module reads the same. */
const KEY = Symbol.for('atc.process-guard');

/** @typedef {{ rejections: number, exceptions: number, last: string | null, lastAt: number | null }} GuardCounts */

/**
 * What the guard has seen since the process started; zeros where no guard was set up.
 * @returns {GuardCounts}
 */
export function guardCounts(target = process) {
	const seen = /** @type {Record<symbol, GuardCounts | undefined>} */ (
		/** @type {unknown} */ (target)
	)[KEY];
	return seen ? { ...seen } : { rejections: 0, exceptions: 0, last: null, lastAt: null };
}

/**
 * One line of what went wrong, for the count shown to the administrator.
 * @param {unknown} reason
 */
function brief(reason) {
	const text = reason instanceof Error ? `${reason.name}: ${reason.message}` : String(reason);
	return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

/**
 * Sets the guard up, once per process.
 * @param {{
 *   error: (fields: { err: unknown, origin?: string }, message: string) => void,
 *   shutdown: (code: number) => void,
 *   graceMs?: number,
 *   exit?: (code: number) => void,
 *   target?: NodeJS.Process | import('node:events').EventEmitter,
 * }} options `error` writes to the structured log of the process; `shutdown` closes it in order
 *   and ends it with the given code; `graceMs` is how long that may take before it is ended anyway.
 */
export function guardProcess({
	error,
	shutdown,
	graceMs = 5000,
	exit = process.exit,
	target = process
}) {
	const holder = /** @type {Record<symbol, GuardCounts | undefined>} */ (
		/** @type {unknown} */ (target)
	);
	if (holder[KEY]) return;
	/** @type {GuardCounts} */
	const counts = { rejections: 0, exceptions: 0, last: null, lastAt: null };
	holder[KEY] = counts;
	/** @param {unknown} reason */
	const note = (reason) => {
		counts.last = brief(reason);
		counts.lastAt = Date.now();
	};
	// writing the error down must not become the next error
	/** @type {(fields: { err: unknown, origin?: string }, message: string) => void} */
	const write = (fields, message) => {
		try {
			error(fields, message);
		} catch {
			/* the log itself failed: the count still says it happened */
		}
	};
	const events = /** @type {import('node:events').EventEmitter} */ (target);
	events.on('unhandledRejection', (/** @type {unknown} */ reason) => {
		counts.rejections++;
		note(reason);
		write({ err: reason }, 'a promise was rejected and nothing handled it; the process goes on');
	});
	let ending = false;
	events.on('uncaughtException', (/** @type {unknown} */ err, /** @type {string} */ origin) => {
		counts.exceptions++;
		note(err);
		write({ err, origin }, 'an error was thrown out of a listener; the process ends');
		// a second one while it closes changes nothing
		if (ending) return;
		ending = true;
		// not unref'd: this timer is what ends a process whose closing hangs
		setTimeout(() => exit(1), graceMs);
		try {
			shutdown(1);
		} catch {
			exit(1);
		}
	});
}
