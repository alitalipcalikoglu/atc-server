// The word "you may go on" between servers. A guarded database runs for LEASE_MS after the last one
// and is then stopped by a timer of its own server (guard.ts). Who gives the word may take it as
// over only OVER_MS after the last answer it had: the time is counted on the other side from a
// moment before that answer, so no clock has to agree with another one.
import { z } from 'zod';
import * as m from '#lib/paraglide/messages.js';
import { jsonBody, safeFetch } from '#lib/server/platform/safe-fetch.js';

export const LEASE_MS = 180_000;
/** More than the container takes to stop (docker.fence) and the clocks can differ in that time. */
const MARGIN_MS = 60_000;
export const OVER_MS = LEASE_MS + MARGIN_MS;

/** By the clock of this process, which never goes back; begun with it, when nobody was heard yet. */
const heard = new Map<string, number>();
export const noteHeard = (id: string, at = performance.now()): void => void heard.set(id, at);
export const forgetHeard = (id: string): void => void heard.delete(id);
/** How long the server of this database has not been heard at the least; longer ones may be unknown. */
export const unheardMs = (id: string, now = performance.now()): number =>
	now - (heard.get(id) ?? 0);

/** Another server may take the place of this database by itself: only that one ends it or takes it. */
export class OtherGuard extends Error {
	constructor() {
		super(m.standby_error_guarded());
	}
}

const nonceOut = z.object({ nonce: z.string().max(100) });

export type Lease = { id: string; url: string; remoteId: string; token: string };

/**
 * Lets the database there go on. `gone`: its server answers and knows nothing of this guard any
 * more. `may`: asked once more right before the word goes out; no: it does not. Throws when the
 * other server does not answer.
 */
export async function giveLease(l: Lease, may: () => boolean): Promise<'given' | 'gone'> {
	const ask = (body: object) =>
		safeFetch(
			`${l.url}/hooks/guard/${encodeURIComponent(l.remoteId)}`,
			{
				method: 'POST',
				timeoutMs: 15_000,
				headers: { authorization: `Bearer ${l.token}`, 'content-type': 'application/json' },
				body: JSON.stringify(body),
				lane: 'checks'
			},
			{ allowHttp: true, allowPrivate: true }
		);
	const first = await ask({});
	if (first.status === 401 || first.status === 409) return 'gone';
	if (first.status !== 200) throw new Error(`HTTP ${first.status}`);
	const { nonce } = nonceOut.parse(jsonBody(first));
	// whatever becomes of the second call, it gives no more time than counted from here
	noteHeard(l.id);
	if (!may()) return 'given';
	const second = await ask({ nonce });
	if (second.status !== 200) throw new Error(`HTTP ${second.status}`);
	return 'given';
}
