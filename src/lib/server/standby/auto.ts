// The taking by itself of a copy: turned on with a third server as the witness, turned off, and the
// look now and then that the witness still does its part.
import * as m from '#lib/paraglide/messages.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { log } from '#lib/server/log.js';
import { fire, resolve } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import { type Job, runningJob, startJob } from '#lib/server/platform/jobs.js';
import { callText } from '#lib/server/servers/parts.js';
import { getServer } from '#lib/server/servers/servers.js';
import { errMessage } from '#lib/shared/error-message.js';
import { forgetHeard, giveLease, type Lease, OtherGuard } from './lease.js';
import { isGone, type WitnessLink, witnessOf } from './link.js';
import {
	getStandby,
	keptOf,
	setStandby,
	type StandbyDeps,
	standbyJobKind,
	type StandbyRow
} from './standby.js';

export type TakeDeps = StandbyDeps & {
	witness?: (s: StandbyRow) => WitnessLink;
	give?: typeof giveLease;
};

export const key = (id: string): string => `copy:${id}`;
export const witnessLink = (s: StandbyRow, db: Db, deps: TakeDeps): WitnessLink | null => {
	if (deps.witness) return deps.witness(s);
	const server = s.witnessId ? getServer(s.witnessId, db) : undefined;
	return server ? witnessOf(server, s.id) : null;
};
export const tokenOf = (s: StandbyRow): string | null =>
	s.tokenEnc ? decryptSecret(s.tokenEnc) : null;
/** False: the witness could not be told. */
export const endOf = (witness: WitnessLink | null): Promise<boolean> =>
	(witness?.end() ?? Promise.resolve()).then(
		() => true,
		(err: unknown) => {
			log.warn({ err: errMessage(err) }, 'standby: the witness was not told of the end');
			return false;
		}
	);

/**
 * Turned on, the database there runs only while this server or the witness says so. In this order:
 * whoever may take the place begins last, and ends first (`autoOff`).
 */
export function autoOn(s: StandbyRow, witnessId: string, deps: TakeDeps = {}): Job {
	const k = keptOf(s, deps);
	return startJob(
		standbyJobKind(s.id),
		async (emit) => {
			const url = getServer(s.serverId, k.db)?.url ?? '';
			if (getStandby(s.id, k.db)?.tokenEnc !== null) throw new Error(m.standby_error_state());
			emit(m.standby_step_guard());
			const witness = witnessLink({ ...s, witnessId }, k.db, deps);
			let token: string | null = null;
			try {
				token = await k.link.guard(true, null);
				if (!token) throw new Error(m.standby_error_answer());
				await witness?.begin({ url, remoteId: s.remoteId, token });
				const lease: Lease = { id: key(s.id), url, remoteId: s.remoteId, token };
				if ((await (deps.give ?? giveLease)(lease, () => true)) !== 'given')
					throw new Error(m.standby_error_answer());
			} catch (e) {
				// nobody gives the word: it goes on without being guarded
				if (!(e instanceof OtherGuard)) {
					await k.link
						.guard(false, token)
						.catch((err: unknown) =>
							log.warn({ err: errMessage(err) }, 'standby: the guard was not taken back')
						);
					await endOf(witness);
				}
				throw new Error(callText(e) ?? errMessage(e), { cause: e });
			}
			setStandby(k.db, s.id, { witnessId, tokenEnc: encryptSecret(token), ending: false });
			return { ok: true };
		},
		{ exclusive: true }
	);
}

export const UNGUARDED = { witnessId: null, tokenEnc: null, ending: false };

/** From the first line on this copy takes no place by itself; then the others are told. */
export async function autoOff(s: StandbyRow, deps: TakeDeps = {}): Promise<void> {
	const k = keptOf(s, deps);
	if (!s.tokenEnc) return;
	// from here on only the word is still given
	setStandby(k.db, s.id, { ending: true });
	await k.link.guard(false, tokenOf(s)).catch((e: unknown) => {
		// it is not there any more, or another server has it by now
		if (!isGone(e) && !(e instanceof OtherGuard)) throw e;
	});
	// before the token goes: from then on it can be turned on anew, with the same witness
	await endOf(witnessLink(s, k.db, deps));
	setStandby(k.db, s.id, UNGUARDED);
	forgetWitness(s, k.db);
	forgetHeard(key(s.id));
}

const ASK_MS = 3600_000;
const AGAIN_MS = 5 * 60_000;
/** When each witness is asked next, and how often in a row it did not do its part. */
const asked = new Map<string, { next: number; failed: number }>();

/**
 * Now and then: that the witness still watches, and it begins anew when it forgot. Without it this
 * copy never takes the place by itself, and nobody would know.
 */
export async function witnessKnows(
	s: StandbyRow,
	{ url, token }: { url: string; token: string },
	deps: TakeDeps
): Promise<void> {
	const db = deps.db ?? getDb();
	const was = asked.get(s.id) ?? { next: 0, failed: 0 };
	if (s.ending || performance.now() < was.next || runningJob(standbyJobKind(s.id))) return;
	const witness = witnessLink(s, db, deps);
	if (!witness) return;
	const names = { name: s.name, server: getServer(s.witnessId ?? '', db)?.name ?? '' };
	const at = `witness:${s.id}`;
	try {
		// heard a moment ago, the other server is not taken over while this runs
		if (!(await witness.watches())) await witness.begin({ url, remoteId: s.remoteId, token });
		asked.set(s.id, { next: performance.now() + ASK_MS, failed: 0 });
		resolve('db.standby', at, { title: say('standby_witness_back', names) }, { db });
	} catch (e) {
		const failed = was.failed + 1;
		asked.set(s.id, { next: performance.now() + AGAIN_MS, failed });
		if (failed < 3) return;
		const body = callText(e) ?? errMessage(e);
		fire(
			'db.standby',
			at,
			{ severity: 'warning', title: say('standby_witness_away', names), body },
			{ db }
		);
	}
}

/** The watch over the witness ends with the guard. */
export function forgetWitness(s: StandbyRow, db: Db): void {
	asked.delete(s.id);
	const names = { name: s.name, server: getServer(s.witnessId ?? '', db)?.name ?? '' };
	resolve('db.standby', `witness:${s.id}`, { title: say('standby_witness_ended', names) }, { db });
}
