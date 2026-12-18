import { eq, sql } from 'drizzle-orm';
import { getDb, type Db } from '../db/index.js';
import { user } from '../db/schema.js';
import { decryptSecret } from '../crypto.js';
import { consumeRecoveryCode, looksLikeRecoveryCode } from '../security/recovery.js';
import { verifyTotp } from '../security/totp.js';

export type UserRow = typeof user.$inferSelect;

export const USERNAME_RE = /^[a-z0-9_.-]{3,32}$/;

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

export function getUserById(id: number, database: Db = getDb()): UserRow | undefined {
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

export type SecondFactorResult = 'totp' | 'recovery' | null;

/** Verify a TOTP code or a recovery code, persisting replay protection / consumption. */
export async function verifySecondFactor(
	row: UserRow,
	input: string,
	database: Db = getDb(),
	now = Date.now()
): Promise<SecondFactorResult> {
	const code = input.trim();
	if (looksLikeRecoveryCode(code)) {
		const remaining = await consumeRecoveryCode(recoveryHashes(row), code);
		if (!remaining) return null;
		// Optimistic guard so two concurrent requests cannot spend the same code.
		const res = database
			.update(user)
			.set({ recoveryCodes: JSON.stringify(remaining), updatedAt: new Date(now).toISOString() })
			.where(sql`${user.id} = ${row.id} and ${user.recoveryCodes} is ${row.recoveryCodes}`)
			.run();
		return res.changes > 0 ? 'recovery' : null;
	}
	if (!row.totpSecretEnc || !row.totpEnabled) return null;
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
			sql`${user.id} = ${row.id} and (${user.totpLastCounter} is null or ${user.totpLastCounter} < ${counter})`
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
