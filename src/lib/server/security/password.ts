import argon2 from 'argon2';

export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;

const HASH_OPTIONS = { type: argon2.argon2id as 2, memoryCost: 65536, timeCost: 3, parallelism: 1 };
/** Recovery codes carry 40 bits of entropy and are single use, so a cheaper hash is acceptable. */
const LOW_COST_OPTIONS = {
	type: argon2.argon2id as 2,
	memoryCost: 16384,
	timeCost: 3,
	parallelism: 1
};

export type PasswordProblem = 'too_short' | 'too_long' | 'contains_username' | 'common';

const DENY = [
	'password',
	'passw0rd',
	'123456',
	'12345678',
	'qwerty',
	'letmein',
	'admin',
	'welcome',
	'iloveyou',
	'abc123'
];

/** Returns the first policy violation, or null when the password is acceptable. */
export function checkPasswordPolicy(password: string, username: string): PasswordProblem | null {
	if (password.length < PASSWORD_MIN) return 'too_short';
	if (password.length > PASSWORD_MAX) return 'too_long';
	const lower = password.toLowerCase();
	if (username && lower.includes(username.toLowerCase())) return 'contains_username';
	const stripped = lower.replace(/[^a-z0-9]/g, '');
	if (
		DENY.some((d) => stripped === d || (stripped.startsWith(d) && stripped.length <= d.length + 4))
	)
		return 'common';
	if (/^(.)\1+$/.test(password)) return 'common';
	return null;
}

export function hashPassword(password: string): Promise<string> {
	return argon2.hash(password, HASH_OPTIONS);
}

export function hashLowCost(value: string): Promise<string> {
	return argon2.hash(value, LOW_COST_OPTIONS);
}

export async function verifyHash(hash: string, value: string): Promise<boolean> {
	try {
		return await argon2.verify(hash, value);
	} catch {
		return false;
	}
}

export function needsRehash(hash: string): boolean {
	return argon2.needsRehash(hash, HASH_OPTIONS);
}

let dummy: Promise<string> | undefined;
/** Verify against a throwaway hash so unknown usernames cost the same time as wrong passwords. */
export async function burnVerify(password: string): Promise<void> {
	dummy ??= hashPassword('dummy-password-for-timing');
	await verifyHash(await dummy, password);
}
