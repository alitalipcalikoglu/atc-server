// Ends the terminals of a sign-in that is over. Each open terminal is asked about every few seconds,
// one question at a time; without an answer it goes on for a short while only: a root shell must not
// stay open because the panel cannot say whose it is.
/** How often each terminal is asked about. */
export const SESSION_CHECK_MS = 3000;
/** Without a "yes" for this long the browser is let go; it signs in again to come back. */
export const UNSURE_MS = 15_000;
/** The agent closes a shell nobody looks at after ten minutes. */
export const LEFT_MS = 11 * 60_000;
export const UNSURE_CLOSE = { code: 1013, reason: 'sign-in could not be checked' };
/**
 * A shell whose page was left is asked about this often: nobody is looking at it, and nobody gets
 * back to it without signing in. It was asked about every 3 seconds for its eleven minutes, a
 * request through the whole panel each time (audit 2026-12-23).
 */
export const LEFT_CHECK_MS = 30_000;

/**
 * @typedef {{ id: string | null, leftAt: number, okAt: number, asking?: boolean, askedAt?: number, end: () => void,
 *   drop: () => void }} Entry
 * @param {{ open: Set<any>, authorize: (entry: any) => Promise<unknown>,
 *   closeShell: (id: string) => Promise<unknown>, now?: () => number }} deps
 */
export function sessionWatch({ open, authorize, closeShell, now = Date.now }) {
	/** @param {Entry} entry */
	async function check(entry) {
		if (entry.leftAt && now() - entry.leftAt > LEFT_MS) return void open.delete(entry);
		// looked at in every round, also while a question waits for its answer
		if (!entry.leftAt && now() - entry.okAt > UNSURE_MS) entry.drop();
		if (entry.asking) return;
		if (entry.leftAt && now() - (entry.askedAt ?? 0) < LEFT_CHECK_MS) return;
		entry.asking = true;
		let signedIn;
		try {
			signedIn = await authorize(entry);
			// answered: a question that got no answer is asked again at the next round
			entry.askedAt = now();
		} catch {
			// no answer is not a no: the shell stays, the next round asks again
			return;
		} finally {
			entry.asking = false;
		}
		if (signedIn) return void (entry.okAt = now());
		if (!open.delete(entry)) return;
		entry.end();
		// taken over by another session that is still signed in
		if (!entry.id || [...open].some((o) => o.id === entry.id)) return;
		await closeShell(entry.id);
	}
	const round = () => Promise.all([...open].map(check));
	/** @type {ReturnType<typeof setInterval> | null} */
	let timer = null;
	return {
		round,
		/**
		 * Looks every `SESSION_CHECK_MS` for as long as a terminal is open; called when one opens.
		 * The timer used to run for the whole life of the panel, terminals or not.
		 */
		wake(every = SESSION_CHECK_MS) {
			if (timer) return;
			timer = setInterval(() => {
				if (open.size === 0) {
					if (timer) clearInterval(timer);
					timer = null;
					return;
				}
				void round();
			}, every);
			timer.unref?.();
		},
		get awake() {
			return timer !== null;
		}
	};
}
