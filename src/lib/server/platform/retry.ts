// A question to the agent that stayed without an answer is asked again before anything is
// concluded from the silence: "no answer" must never be read as "nothing there".
import { setTimeout as sleep } from 'node:timers/promises';
import { errMessage } from '#lib/shared/error-message.js';

/** The pause between two tries; tests shorten it. */
export const retryPause = { ms: 1000 };

/**
 * The answer of `work`, asked up to `tries` times. `final` says which failures are answers in
 * themselves (a "not found") and are thrown at once. The last failure is thrown as it is.
 */
export async function retried<T>(
	work: () => Promise<T>,
	{
		tries = 3,
		final = () => false,
		signal
	}: { tries?: number; final?: (err: unknown) => boolean; signal?: AbortSignal } = {}
): Promise<T> {
	for (let n = 1; ; n++) {
		try {
			return await work();
		} catch (err) {
			if (n >= tries || final(err) || signal?.aborted) throw err;
			await sleep(retryPause.ms);
		}
	}
}

/** `what: reason`, for a job log. */
export const because = (what: string, err: unknown): string => `${what}: ${errMessage(err)}`;
