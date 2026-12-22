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
 * @typedef {{ id: string | null, leftAt: number, okAt: number, asking?: boolean, end: () => void,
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
		entry.asking = true;
		let signedIn;
		try {
			signedIn = await authorize(entry);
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
	return { round: () => Promise.all([...open].map(check)) };
}
