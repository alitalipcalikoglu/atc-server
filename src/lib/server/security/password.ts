import argon2 from 'argon2';
import { MIN_PASSWORD_LENGTH } from '#lib/security.js';
import { BusyError } from '#lib/server/busy.js';
import * as m from '#lib/paraglide/messages.js';

export const PASSWORD_MIN = MIN_PASSWORD_LENGTH;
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

/**
 * Each hash takes 64 MiB and a core for a moment; a burst of logins (or a script hammering the
 * login form from many addresses) must not take the server's memory. At most HASH_SLOTS run at
 * once, HASH_QUEUE wait in line for at most HASH_WAIT_MS; anything more is refused as busy (the
 * login answers "try again", and the attempt is not counted as a wrong password). Sign-ins from an
 * address the account knows have a line of their own, HASH_FIRST_QUEUE long.
 */
export const HASH_SLOTS = 2;
export const HASH_QUEUE = 16;
export const HASH_FIRST_QUEUE = 8;
export const HASH_WAIT_MS = 10_000;

export class HashBusyError extends BusyError {}

let running = 0;
const waiting: { go: () => void; timer: NodeJS.Timeout; first: boolean }[] = [];

function release(): void {
	const next = waiting.shift();
	if (next) {
		clearTimeout(next.timer);
		next.go();
	} else running--;
}

/** Runs `work` in a hash slot, waiting in line when they are all taken. */
export async function withHashSlot<T>(
	work: () => Promise<T>,
	{
		waitMs = HASH_WAIT_MS,
		first = false
	}: {
		waitMs?: number;
		/**
		 * Ahead of the others, in a line of their own: a sign-in from an address the account has signed
		 * in from. Review: a flood of sign-ins from many addresses kept the line full, and the
		 * administrator was answered "busy" with them. That line has an end too (review: a burst from
		 * one known address waited without a limit).
		 */
		first?: boolean;
	} = {}
): Promise<T> {
	if (running < HASH_SLOTS) running++;
	else {
		const ahead = waiting.filter((w) => w.first === first).length;
		if (ahead >= (first ? HASH_FIRST_QUEUE : HASH_QUEUE)) throw new HashBusyError(m.auth_busy());
		await new Promise<void>((resolve, reject) => {
			const entry = {
				first,
				go: resolve,
				timer: setTimeout(() => {
					waiting.splice(waiting.indexOf(entry), 1);
					reject(new HashBusyError(m.auth_busy()));
				}, waitMs)
			};
			// behind those that came first with the same right
			const at = first ? waiting.findIndex((w) => !w.first) : -1;
			if (at >= 0) waiting.splice(at, 0, entry);
			else waiting.push(entry);
		});
	}
	try {
		return await work();
	} finally {
		release();
	}
}

/** How many hashes run and wait now (tests, health). */
export const hashLoad = () => ({ running, waiting: waiting.length });

export function hashPassword(password: string): Promise<string> {
	return withHashSlot(() => argon2.hash(password, HASH_OPTIONS));
}

/** One place in the line for all of them, one after the other. */
export function hashAllLowCost(values: readonly string[]): Promise<string[]> {
	return withHashSlot(async () => {
		const out: string[] = [];
		for (const v of values) out.push(await argon2.hash(v, LOW_COST_OPTIONS));
		return out;
	});
}

/**
 * Which of the hashes is of `value`, or -1; each is checked, so the time does not tell which. One
 * place in the line for all: they took ten, and a full line failed a code that was partly checked
 * (review). Ahead of the others: whoever gets here gave the password.
 */
export function matchingHash(hashes: readonly string[], value: string): Promise<number> {
	return withHashSlot(
		async () => {
			let found = -1;
			for (const [i, h] of hashes.entries())
				if ((await argon2.verify(h, value).catch(() => false)) && found < 0) found = i;
			return found;
		},
		{ first: true }
	);
}

/** False for a wrong value or a broken hash; a full line throws HashBusyError instead. */
export async function verifyHash(
	hash: string,
	value: string,
	opts: { first?: boolean } = {}
): Promise<boolean> {
	return withHashSlot(async () => {
		try {
			return await argon2.verify(hash, value);
		} catch {
			return false;
		}
	}, opts);
}

export function needsRehash(hash: string): boolean {
	return argon2.needsRehash(hash, HASH_OPTIONS);
}

let dummy: Promise<string> | undefined;
/** Verify against a throwaway hash so unknown usernames cost the same time as wrong passwords. */
export async function burnVerify(password: string): Promise<void> {
	// a refusal (a full line) is not kept: it was the answer to every unknown name until the panel
	// started again, and told them from the known ones (review)
	dummy ??= hashPassword('dummy-password-for-timing').catch((e: unknown) => {
		dummy = undefined;
		throw e;
	});
	await verifyHash(await dummy, password);
}
