import { randomInt } from 'node:crypto';
import { hashLowCost, verifyHash } from './password.js';

// Base32 without ambiguous characters (no 0/o, 1/i/l).
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
export const RECOVERY_CODE_COUNT = 10;

export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT): string[] {
	const part = () => Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
	return Array.from({ length: count }, () => `${part()}-${part()}`);
}

export function normalizeRecoveryCode(input: string): string {
	return input.trim().toLowerCase().replace(/\s+/g, '');
}

export function looksLikeRecoveryCode(input: string): boolean {
	return /^[a-z2-9]{4}-?[a-z2-9]{4}$/.test(normalizeRecoveryCode(input));
}

export function hashRecoveryCodes(codes: string[]): Promise<string[]> {
	return Promise.all(codes.map((c) => hashLowCost(c)));
}

/**
 * Find the hash matching `input`. Returns the remaining hashes (the used one removed) or null.
 * Every hash is checked so timing does not reveal the position.
 */
export async function consumeRecoveryCode(
	hashes: string[],
	input: string
): Promise<string[] | null> {
	const code = normalizeRecoveryCode(input);
	const normalized = code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
	const results = await Promise.all(hashes.map((h) => verifyHash(h, normalized)));
	const index = results.indexOf(true);
	if (index === -1) return null;
	return hashes.filter((_, i) => i !== index);
}
