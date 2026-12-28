import { and, eq, isNull, lt, or, sql } from 'drizzle-orm';
import { getDb, type Db, type DbOrTx } from '../db/index.js';
import { user } from '../db/schema.js';
import { decryptSecret } from '../crypto.js';
import { consumeRecoveryCode, looksLikeRecoveryCode } from '../security/recovery.js';
import { verifyTotp } from '../security/totp.js';

export type UserRow = typeof user.$inferSelect;

export const USERNAME_RE = /^[a-z0-9_.-]{3,32}$/;

/** Names the panel itself writes into the audit log: an account called so could pass for it. */
const RESERVED = new Set(['system', 'setup', 'unknown', 'root', 'panel', 'restore', 'api', 'atc']);
export type NameProblem = 'invalid' | 'reserved' | 'taken';

/** Why an account cannot be called this; `own` is the account that asks for another name. */
export function nameProblem(
	username: string,
	database: DbOrTx = getDb(),
	own?: number
): NameProblem | null {
	if (!USERNAME_RE.test(username)) return 'invalid';
	if (RESERVED.has(username)) return 'reserved';
	const row = database.select({ id: user.id }).from(user).where(eq(user.username, username)).get();
	return row && row.id !== own ? 'taken' : null;
}

let setupDone = false;

export function countUsers(database: Db = getDb()): number {
	return (
		database
			.select({ n: sql<number>`count(*)` })
			.from(user)
			.get()?.n ?? 0
	);
}

/** True once the first user exists; cached because it can only flip one way. */
export function isSetupDone(database: Db = getDb()): boolean {
	if (setupDone) return true;
	setupDone = countUsers(database) > 0;
	return setupDone;
}

export function markSetupDone(): void {
	setupDone = true;
}

export function getUserByUsername(username: string, database: Db = getDb()): UserRow | undefined {
	return database.select().from(user).where(eq(user.username, username)).get();
}

export function getUserById(id: number, database: DbOrTx = getDb()): UserRow | undefined {
	return database.select().from(user).where(eq(user.id, id)).get();
}

export function recoveryHashes(row: UserRow): string[] {
	if (!row.recoveryCodes) return [];
	try {
		const parsed: unknown = JSON.parse(row.recoveryCodes);
		return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
	} catch {
		return [];
	}
}

/** Another password, or another state of two-step sign-in: what goes with `authVersion`. */
export const nextAuthVersion = sql`${user.authVersion} + 1`;

/** The account with the password and the two-step sign-in `row` was read with. */
export const unchanged = (row: Pick<UserRow, 'id' | 'authVersion'>) =>
	and(eq(user.id, row.id), eq(user.authVersion, row.authVersion));

/**
 * The account as `row` read it, two-step sign-in still on. Before: a code checked against a secret
 * that was exchanged or switched off meanwhile was still taken.
 */
const asRead = (row: UserRow) => and(unchanged(row), eq(user.totpEnabled, true));

export type SecondFactorResult = 'totp' | 'recovery' | null;

/** Verify a TOTP code or a recovery code, persisting replay protection / consumption. */
export async function verifySecondFactor(
	row: UserRow,
	input: string,
	database: Db = getDb(),
	now = Date.now()
): Promise<SecondFactorResult> {
	if (!row.totpEnabled) return null;
	const code = input.trim();
	if (looksLikeRecoveryCode(code)) {
		const remaining = await consumeRecoveryCode(recoveryHashes(row), code);
		if (!remaining) return null;
		// Optimistic guard so two concurrent requests cannot spend the same code.
		const res = database
			.update(user)
			.set({ recoveryCodes: JSON.stringify(remaining), updatedAt: new Date(now).toISOString() })
			.where(and(asRead(row), eq(user.recoveryCodes, row.recoveryCodes!)))
			.run();
		return res.changes > 0 ? 'recovery' : null;
	}
	if (!row.totpSecretEnc) return null;
	let secret: string;
	try {
		secret = decryptSecret(row.totpSecretEnc);
	} catch {
		return null;
	}
	const counter = verifyTotp(secret, code.replace(/\s+/g, ''), row.totpLastCounter, now);
	if (counter === null) return null;
	const res = database
		.update(user)
		.set({ totpLastCounter: counter })
		.where(
			and(
				asRead(row),
				eq(user.totpSecretEnc, row.totpSecretEnc),
				or(isNull(user.totpLastCounter), lt(user.totpLastCounter, counter))
			)
		)
		.run();
	return res.changes > 0 ? 'totp' : null;
}

/** What the two-step cards show for an account (Settings › Security, the panel home's dialog). */
export function twoFactorSummary(row: UserRow): {
	totpEnabled: boolean;
	recoveryRemaining: number;
} {
	return { totpEnabled: row.totpEnabled, recoveryRemaining: recoveryHashes(row).length };
}
