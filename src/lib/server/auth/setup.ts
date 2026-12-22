import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { config } from '../config.js';
import { decryptSecret, encryptSecret } from '../crypto.js';
import { log } from '../log.js';
import { signPayload, verifyPayload } from '../security/signed-cookie.js';
import { isSetupDone } from './users.js';

export const SETUP_COOKIE = 'atc_setup';
export const SETUP_TTL_MS = 30 * 60 * 1000;

export function setupTokenPath(dataDir: string = config.DATA_DIR): string {
	return join(dataDir, 'setup-token');
}

export function setupUrl(): string {
	const base =
		config.ORIGIN ?? `http://${config.HOST === '0.0.0.0' ? '<host>' : config.HOST}:${config.PORT}`;
	return `${base.replace(/\/$/, '')}/setup`;
}

/** Create the one-time setup token on boot while no user exists. */
export function ensureSetupToken(): void {
	if (isSetupDone()) {
		removeSetupToken();
		return;
	}
	const token = randomBytes(32).toString('hex');
	const path = setupTokenPath();
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${token}\n`, { mode: 0o600 });
	chmodSync(path, 0o600);
	// the token itself stays out of the journal, which more accounts read than this file (review)
	log.info('Setup token written; print it with: sudo node scripts/setup.mjs --print-setup-token');
	log.info(`Open ${setupUrl()} and enter the token to create the administrator`);
}

export function removeSetupToken(dataDir: string = config.DATA_DIR): void {
	rmSync(setupTokenPath(dataDir), { force: true });
}

export function checkSetupToken(input: string, dataDir: string = config.DATA_DIR): boolean {
	const path = setupTokenPath(dataDir);
	if (!existsSync(path)) return false;
	const expected = Buffer.from(readFileSync(path, 'utf8').trim());
	const given = Buffer.from(input.trim());
	return (
		expected.length > 0 && expected.length === given.length && timingSafeEqual(expected, given)
	);
}

export interface SetupState {
	step: 2;
}

/** The state is encrypted (it holds the TOTP secret and plain recovery codes) and HMAC signed. */
export function sealSetupState(state: SetupState, key: string = config.APP_KEY, now = Date.now()) {
	return signPayload(
		'setup',
		{ s: encryptSecret(JSON.stringify(state), key) },
		SETUP_TTL_MS,
		key,
		now
	);
}

export function openSetupState(
	value: string | undefined,
	key: string = config.APP_KEY,
	now = Date.now()
): SetupState | null {
	const payload = verifyPayload<{ s?: unknown }>('setup', value, key, now);
	if (!payload || typeof payload.s !== 'string') return null;
	try {
		return JSON.parse(decryptSecret(payload.s, key)) as SetupState;
	} catch {
		return null;
	}
}
