// The accounts of the panel and the invitations to it. An administrator names somebody and a role; the
// panel gives a link that works once, and whoever opens it chooses the password: nobody else ever
// knows it. Every rule that keeps the panel from losing its last administrator is checked inside the
// transaction that writes, so two administrators at once cannot remove each other.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { and, count, eq, gt, inArray, isNull, lte, max, or } from 'drizzle-orm';
import type { Role } from '#lib/access.js';
import type { AccountView, InviteView } from '#lib/accounts.js';
import { nameProblem, type NameProblem } from '#lib/server/auth/users.js';
import { getDb, type Db, type DbOrTx } from '#lib/server/db/index.js';
import {
	apiKey,
	loginAttempt,
	pushSubscription,
	session,
	user,
	userInvite
} from '#lib/server/db/schema.js';
import { checkPasswordPolicy, hashPassword, type PasswordProblem } from '../security/password.js';

export const INVITE_HOURS = 72;
/** Accounts and open invitations together. */
export const ACCOUNTS_MAX = 50;

const hashOf = (token: string): string => createHash('sha256').update(token).digest('hex');
const open = (now: number) => gt(userInvite.expiresAt, new Date(now).toISOString());

export function listAccounts(db: Db = getDb()): AccountView[] {
	return db
		.select({
			id: user.id,
			username: user.username,
			role: user.role,
			totpEnabled: user.totpEnabled,
			createdAt: user.createdAt,
			lastSeenAt: max(session.lastSeenAt),
			sessions: count(session.id)
		})
		.from(user)
		.leftJoin(session, eq(session.userId, user.id))
		.groupBy(user.id)
		.orderBy(user.id)
		.all();
}

export const listInvites = (db: Db = getDb(), now = Date.now()): InviteView[] =>
	db
		.select({
			id: userInvite.id,
			username: userInvite.username,
			role: userInvite.role,
			expiresAt: userInvite.expiresAt
		})
		.from(userInvite)
		.where(open(now))
		.orderBy(userInvite.createdAt)
		.all();

export type Refused<W extends string> = { ok: false; why: W };
const refused = <W extends string>(why: W): Refused<W> => ({ ok: false, why });

/** Whether `id` is an administrator at this moment: it may have lost that since its request began. */
const isAdmin = (id: number, db: DbOrTx): boolean =>
	db.select({ role: user.role }).from(user).where(eq(user.id, id)).get()?.role === 'admin';

/** The link's token is given once, here; the panel keeps only its hash. A second invitation of a name replaces the first. */
export function invite(
	by: number,
	who: { username: string; role: Role },
	db: Db = getDb(),
	now = Date.now()
): { ok: true; token: string } | Refused<NameProblem | 'full' | 'forbidden'> {
	const token = randomBytes(32).toString('base64url');
	return db.transaction((tx) => {
		if (!isAdmin(by, tx)) return refused('forbidden');
		const problem = nameProblem(who.username, tx);
		if (problem) return refused(problem);
		tx.delete(userInvite)
			.where(lte(userInvite.expiresAt, new Date(now).toISOString()))
			.run();
		tx.delete(userInvite).where(eq(userInvite.username, who.username)).run();
		const rows = (t: typeof user | typeof userInvite) =>
			tx.select({ n: count() }).from(t).get()?.n ?? 0;
		if (rows(user) + rows(userInvite) >= ACCOUNTS_MAX) return refused('full');
		tx.insert(userInvite)
			.values({
				id: randomUUID(),
				tokenHash: hashOf(token),
				...who,
				createdBy: by,
				createdAt: new Date(now).toISOString(),
				expiresAt: new Date(now + INVITE_HOURS * 3_600_000).toISOString()
			})
			.run();
		return { ok: true as const, token };
	});
}

/** The name it was for; undefined when it is gone already. */
export const withdrawInvite = (id: string, db: Db = getDb()): string | undefined =>
	db.delete(userInvite).where(eq(userInvite.id, id)).returning().get()?.username;

const inviteOf = (token: string, db: DbOrTx, now: number) =>
	db
		.select()
		.from(userInvite)
		.where(and(eq(userInvite.tokenHash, hashOf(token)), open(now)))
		.get();

/** Makes the account an invitation is for, with the password its owner chose, and ends the invitation. */
export async function acceptInvite(
	token: string,
	given: { password: string; confirm: string },
	db: Db = getDb(),
	now = Date.now()
): Promise<
	| { ok: true; id: number; username: string; role: Role }
	| Refused<'gone' | 'mismatch' | 'taken'>
	| { ok: false; why: 'policy'; problem: PasswordProblem }
> {
	const found = inviteOf(token, db, now);
	if (!found) return refused('gone');
	const problem = checkPasswordPolicy(given.password, found.username);
	if (problem) return { ok: false, why: 'policy', problem };
	if (given.password !== given.confirm) return refused('mismatch');
	const passwordHash = await hashPassword(given.password);
	return db.transaction((tx) => {
		// the hash took a moment: withdrawn, or used from a second window meanwhile
		const { username, role, id } = inviteOf(token, tx, now) ?? {};
		if (!username || !role || !id) return refused('gone');
		tx.delete(userInvite).where(eq(userInvite.id, id)).run();
		if (nameProblem(username, tx)) return refused('taken');
		const at = new Date(now).toISOString();
		const made = tx
			.insert(user)
			.values({ username, role, passwordHash, createdAt: at, updatedAt: at })
			.returning({ id: user.id })
			.get();
		return { ok: true as const, id: made.id, username, role };
	});
}

type Changed = { ok: true; username: string } | Refused<'gone' | 'self' | 'forbidden'>;

/**
 * Runs `work` for another account. Nobody does this to the own one: whoever takes the own role away
 * or deletes the own account cannot take it back, and with that rule one administrator always stays.
 */
const onOther = (by: number, id: number, db: Db, work: (tx: DbOrTx) => void): Changed =>
	db.transaction((tx) => {
		if (!isAdmin(by, tx)) return refused('forbidden');
		if (by === id) return refused('self');
		const row = tx.select({ username: user.username }).from(user).where(eq(user.id, id)).get();
		if (!row) return refused('gone');
		work(tx);
		return { ok: true as const, username: row.username };
	});

/**
 * The browsers it gets alerts in. Those from before a subscription had an account go too: one of
 * them may be this account's, and whoever stays turns theirs on again with one press.
 */
const dropPushOf = (id: number, tx: DbOrTx): void =>
	void tx
		.delete(pushSubscription)
		.where(or(eq(pushSubscription.userId, id), isNull(pushSubscription.userId)))
		.run();

/** Another role: open pages, streams and terminals of the account end with its sessions. */
export const setRole = (by: number, id: number, role: Role, db: Db = getDb()): Changed =>
	onOther(by, id, db, (tx) => {
		tx.update(user).set({ role, updatedAt: new Date().toISOString() }).where(eq(user.id, id)).run();
		tx.delete(session).where(eq(session.userId, id)).run();
		if (role === 'admin') return;
		// what it had made as an administrator would go on for it
		tx.delete(apiKey).where(eq(apiKey.createdBy, id)).run();
		tx.delete(userInvite).where(eq(userInvite.createdBy, id)).run();
		dropPushOf(id, tx);
	});

export const endSessionsOf = (by: number, id: number, db: Db = getDb()): Changed =>
	onOther(by, id, db, (tx) => tx.delete(session).where(eq(session.userId, id)).run());

/** Its sessions, API keys and open invitations go with it; the audit log keeps what it did. */
export const deleteAccount = (by: number, id: number, db: Db = getDb()): Changed =>
	onOther(by, id, db, (tx) => {
		dropPushOf(id, tx);
		// the next account of this name signed in nowhere yet
		const name = tx.select({ name: user.username }).from(user).where(eq(user.id, id));
		tx.delete(loginAttempt).where(inArray(loginAttempt.username, name)).run();
		tx.delete(user).where(eq(user.id, id)).run();
	});
