// The rules of the admin's own account: its name, its password and its second factor. Every change
// here is made only over the row it was checked against, so two at once do not undo each other.
import { eq } from 'drizzle-orm';
import {
	nameProblem,
	nextAuthVersion,
	unchanged,
	type NameProblem,
	type UserRow
} from '#lib/server/auth/users.js';
import { revokeOtherSessions } from '#lib/server/auth/sessions.js';
import { encryptSecret } from '#lib/server/crypto.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { loginAttempt, user } from '#lib/server/db/schema.js';
import {
	checkPasswordPolicy,
	hashPassword,
	verifyHash,
	type PasswordProblem
} from '#lib/server/security/password.js';
import { secondFactorBySession } from '#lib/server/security/ratelimit.js';
import { generateRecoveryCodes, hashRecoveryCodes } from '#lib/server/security/recovery.js';
import { clearSecondFactor } from '#lib/server/security/second-factor-lock.js';
import { verifyTotp } from '#lib/server/security/totp.js';

type Locked = { ok: false; why: 'locked'; minutes: number };
const lockedFor = (key: string): Locked | null => {
	const wait = secondFactorBySession.blockedFor(key);
	return wait > 0 ? { ok: false, why: 'locked', minutes: Math.ceil(wait / 60) } : null;
};

/** Writes `values` over the row as it was read; false when something else changed it meanwhile. */
const writeOver = (row: UserRow, values: Partial<UserRow>): boolean =>
	getDb()
		.update(user)
		.set({ ...values, authVersion: nextAuthVersion, updatedAt: new Date().toISOString() })
		.where(unchanged(row))
		.run().changes > 0;

/** Null when it is done, else why the account cannot be called that. */
export function renameUser(id: number, username: string, db: Db = getDb()): NameProblem | null {
	return db.transaction(
		(tx) => {
			const problem = nameProblem(username, tx, id);
			if (problem) return problem;
			const before = tx.select({ name: user.username }).from(user).where(eq(user.id, id)).get();
			tx.update(user)
				.set({ username, updatedAt: new Date().toISOString() })
				.where(eq(user.id, id))
				.run();
			if (before && before.name !== username) {
				// where it signed in from goes along: its own places stay out of the lock of its name, and
				// one never seen is told of. Those of an account that had the new name once are not its own
				tx.delete(loginAttempt).where(eq(loginAttempt.username, username)).run();
				tx.update(loginAttempt)
					.set({ username })
					.where(eq(loginAttempt.username, before.name))
					.run();
			}
			return null;
		},
		{ behavior: 'immediate' }
	);
}

export type PasswordChange =
	| { ok: true }
	| Locked
	| { ok: false; why: 'busy' | 'wrong' | 'mismatch' | 'changed' }
	| { ok: false; why: 'policy'; problem: PasswordProblem };

export async function changePassword(
	row: UserRow,
	sessionId: string,
	given: { current: string; password: string; confirm: string }
): Promise<PasswordChange> {
	const limitKey = `pw:${sessionId}`;
	const locked = lockedFor(limitKey);
	if (locked) return locked;
	const release = secondFactorBySession.reserve(limitKey);
	if (!release) return { ok: false, why: 'busy' };
	try {
		if (!(await verifyHash(row.passwordHash, given.current))) {
			secondFactorBySession.fail(limitKey);
			return { ok: false, why: 'wrong' };
		}
	} finally {
		release();
	}
	const problem = checkPasswordPolicy(given.password, row.username);
	if (problem) return { ok: false, why: 'policy', problem };
	if (given.password !== given.confirm) return { ok: false, why: 'mismatch' };
	secondFactorBySession.reset(limitKey);
	if (!writeOver(row, { passwordHash: await hashPassword(given.password) }))
		return { ok: false, why: 'changed' };
	// whoever knew the old password may be signed in with it
	revokeOtherSessions(row.id, sessionId);
	return { ok: true };
}

/** The recovery codes are given once, here; the panel keeps only their hashes. */
export type NewCodes = { ok: true; codes: string[] };

export async function enableTotp(
	row: UserRow,
	secret: string,
	code: string
): Promise<NewCodes | Locked | { ok: false; why: 'code' | 'changed' }> {
	const limitKey = `totp-enable:${row.id}`;
	const locked = lockedFor(limitKey);
	if (locked) return locked;
	const counter = verifyTotp(secret, code.replace(/\s+/g, ''), null);
	if (counter === null) {
		secondFactorBySession.fail(limitKey);
		return { ok: false, why: 'code' };
	}
	secondFactorBySession.reset(limitKey);
	const codes = generateRecoveryCodes();
	const written = writeOver(row, {
		totpSecretEnc: encryptSecret(secret),
		totpEnabled: true,
		totpLastCounter: counter,
		recoveryCodes: JSON.stringify(await hashRecoveryCodes(codes))
	});
	// before: of two at once the later one won, and the codes shown for the other were worth nothing
	if (!written) return { ok: false, why: 'changed' };
	clearSecondFactor(row.id);
	return { ok: true, codes };
}

export function disableTotp(id: number): void {
	getDb()
		.update(user)
		.set({
			totpEnabled: false,
			authVersion: nextAuthVersion,
			totpSecretEnc: null,
			totpLastCounter: null,
			recoveryCodes: null,
			updatedAt: new Date().toISOString()
		})
		.where(eq(user.id, id))
		.run();
	clearSecondFactor(id);
}

/** Null when the second factor is off, or the account changed meanwhile. */
export async function regenerateCodes(row: UserRow): Promise<string[] | null> {
	if (!row.totpEnabled) return null;
	const codes = generateRecoveryCodes();
	const recoveryCodes = JSON.stringify(await hashRecoveryCodes(codes));
	return writeOver(row, { recoveryCodes }) ? codes : null;
}
