import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, runMigrations, type Db } from '../db/index.js';
import { user } from '../db/schema.js';
import { hashPassword } from '../security/password.js';
import { loginByIp, loginByUsername } from '../security/ratelimit.js';
import { attemptPassword } from './login.js';

const PASSWORD = 'correct horse battery';
let db: Db;
beforeEach(async () => {
	db = createDb(':memory:');
	runMigrations(db);
	const at = new Date().toISOString();
	db.insert(user)
		.values({
			username: 'admin',
			passwordHash: await hashPassword(PASSWORD),
			createdAt: at,
			updatedAt: at
		})
		.run();
});
afterEach(() => {
	loginByIp.clear();
	loginByUsername.clear();
});

describe('the locks of the sign-in', () => {
	// regression (audit): five wrong passwords from anywhere kept the only administrator out
	it('keeps a stranger from locking out an address the account signs in from', async () => {
		expect(await attemptPassword('admin', PASSWORD, '198.51.100.1', db)).toMatchObject({
			ok: true
		});
		for (let i = 0; i < 5; i++) await attemptPassword('admin', 'wrong', `203.0.113.${i}`, db);
		expect(await attemptPassword('admin', PASSWORD, '198.51.100.1', db)).toMatchObject({
			ok: true
		});
	});

	it('goes on locking the name for every other address', async () => {
		for (let i = 0; i < 5; i++) await attemptPassword('admin', 'wrong', `203.0.113.${i}`, db);
		const r = await attemptPassword('admin', PASSWORD, '198.51.100.9', db);
		expect(r.ok).toBe(false);
		expect((r as { lockedFor?: number }).lockedFor).toBeGreaterThan(0);
	});

	it('locks a known address that guesses itself', async () => {
		await attemptPassword('admin', PASSWORD, '198.51.100.1', db);
		for (let i = 0; i < 10; i++) await attemptPassword('admin', 'wrong', '198.51.100.1', db);
		expect((await attemptPassword('admin', PASSWORD, '198.51.100.1', db)).ok).toBe(false);
	}, 30_000);
});
