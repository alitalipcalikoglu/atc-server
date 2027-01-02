// This server as the third one: it says nothing about the data and only keeps two others from
// running the same database at once. As long as it reaches the one that runs it, no other may.
import { eq } from 'drizzle-orm';
import * as m from '#lib/paraglide/messages.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { dbWitness } from '#lib/server/db/schema.js';
import { log } from '#lib/server/log.js';
import { errMessage } from '#lib/shared/error-message.js';
import { forgetHeard, giveLease, type Lease, OVER_MS, unheardMs } from './lease.js';

const key = (id: string): string => `witness:${id}`;

/**
 * Begins to watch, or goes on with another token; one it closed before begins anew. Throws when it
 * does not reach the database's server: as the third one it would be of no use.
 */
export async function beginWitness(
	l: Lease,
	{ db = getDb(), give = giveLease }: { db?: Db; give?: typeof giveLease } = {}
): Promise<void> {
	// whoever asks learns only whether it worked: the address is theirs, the network is this one's
	const end = await give({ ...l, id: key(l.id) }, () => true).catch((err: unknown) => {
		log.warn({ witness: l.id, err: errMessage(err) }, 'witness: no answer');
		return null;
	});
	if (end !== 'given') throw new Error(m.standby_error_unreached());
	const set = {
		url: l.url,
		remoteId: l.remoteId,
		tokenEnc: encryptSecret(l.token),
		closedAt: null,
		heardAt: new Date().toISOString(),
		createdAt: new Date().toISOString()
	};
	db.insert(dbWitness)
		.values({ id: l.id, ...set })
		.onConflictDoUpdate({ target: dbWitness.id, set })
		.run();
}

/** It knows this copy and gives the word. */
export const watches = (id: string, db: Db = getDb()): boolean =>
	db.select().from(dbWitness).where(eq(dbWitness.id, id)).get()?.closedAt === null;

export function endWitness(id: string, db: Db = getDb()): void {
	db.delete(dbWitness).where(eq(dbWitness.id, id)).run();
	forgetHeard(key(id));
}

/**
 * Whether the copy may take the place. Yes is kept: this server gives no word any more for the
 * database, whatever it hears. No: it reached the other one a short while ago.
 */
export function closeWitness(id: string, db: Db = getDb(), now = performance.now()): boolean {
	const row = db.select().from(dbWitness).where(eq(dbWitness.id, id)).get();
	if (!row) return false;
	if (row.closedAt) return true;
	if (unheardMs(key(id), now) < OVER_MS) return false;
	db.update(dbWitness)
		.set({ closedAt: new Date().toISOString() })
		.where(eq(dbWitness.id, id))
		.run();
	return true;
}

/** One nobody has heard of for this long was forgotten by its copy. */
const GONE_MS = 30 * 86_400_000;

/** Every minute: the word for each database whose server answers. */
export async function tendWitnesses({
	db = getDb(),
	give = giveLease,
	up = () => performance.now()
}: { db?: Db; give?: typeof giveLease; up?: () => number } = {}): Promise<void> {
	const age = (r: { heardAt: string | null; createdAt: string }): number =>
		Date.now() - Date.parse(r.heardAt ?? r.createdAt);
	const rows = db.select().from(dbWitness).all();
	await Promise.all(
		rows
			.filter((r) => {
				if (!r.closedAt) return true;
				if (age(r) > GONE_MS) endWitness(r.id, db);
				return false;
			})
			.map(async (r) => {
				const lease = { ...r, id: key(r.id), token: decryptSecret(r.tokenEnc) };
				const open = () => {
					const now = db.select().from(dbWitness).where(eq(dbWitness.id, r.id)).get();
					return !!now && !now.closedAt;
				};
				const end = await give(lease, open).catch((err: unknown) =>
					log.info({ witness: r.id, err: errMessage(err) }, 'witness: no answer')
				);
				// (after a month switched off it asks first, for a day)
				const lost = age(r) > GONE_MS && up() > 86_400_000;
				if (end === 'gone' || (end !== 'given' && lost)) endWitness(r.id, db);
				if (end === 'given' && age(r) > 3600_000)
					db.update(dbWitness)
						.set({ heardAt: new Date().toISOString() })
						.where(eq(dbWitness.id, r.id))
						.run();
			})
	);
}
