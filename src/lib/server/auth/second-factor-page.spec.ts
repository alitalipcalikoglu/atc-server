import type { Cookies } from '@sveltejs/kit';
import { afterEach, expect, it, vi } from 'vitest';
import * as m from '#lib/paraglide/messages.js';
import type { Db } from '../db/index.js';

const state = vi.hoisted((): { db: Db | null } => ({ db: null }));
vi.mock('../db/index.js', async (orig) => ({
	...(await orig<typeof import('../db/index.js')>()),
	getDb: () => state.db
}));
// its route table comes with the panel's own database
vi.mock('#lib/server/auth/next-page.js', () => ({ nextPage: () => Promise.resolve('/') }));
const { createDb, runMigrations } = await import('../db/index.js');
const { loginAttempt, secondFactorLock, session, user } = await import('../db/schema.js');
const { setPendingLogin } = await import('./login.js');
const { getUserByUsername } = await import('./users.js');
const { HASH_FIRST_QUEUE, HASH_SLOTS, hashLoad, withHashSlot } =
	await import('../security/password.js');
const { generateRecoveryCodes, hashRecoveryCodes } = await import('../security/recovery.js');
const { secondFactorBySession } = await import('../security/ratelimit.js');
const { actions } = await import('../../../routes/(auth)/login/totp/+page.server.js');
afterEach(() => secondFactorBySession.clear());

// review: with the line of the hashes full, a recovery code nobody had looked at counted as a wrong
// one, and the page became an error page
it('says "try again" when the hashes are busy, and counts nothing', async () => {
	const db: Db = createDb(':memory:');
	runMigrations(db);
	state.db = db;
	const codes = generateRecoveryCodes(2);
	const at = new Date().toISOString();
	db.insert(user)
		.values({
			username: 'admin',
			passwordHash: 'x',
			totpEnabled: true,
			recoveryCodes: JSON.stringify(await hashRecoveryCodes(codes)),
			createdAt: at,
			updatedAt: at
		})
		.run();
	const kept = new Map<string, string>();
	const cookies = {
		get: (n: string) => kept.get(n),
		set: (n: string, v: string) => void kept.set(n, v),
		delete: (n: string) => void kept.delete(n)
	} as unknown as Cookies;
	setPendingLogin(cookies, getUserByUsername('admin', db)!, '/');
	const send = (code: string) =>
		Promise.resolve(
			actions.default({
				request: new Request('http://panel/login/totp', {
					method: 'POST',
					body: new URLSearchParams({ code })
				}),
				cookies,
				getClientAddress: () => '::1'
			} as never)
		);

	const opens: (() => void)[] = [];
	const full = Array.from({ length: HASH_SLOTS + HASH_FIRST_QUEUE }, () =>
		withHashSlot(() => new Promise<void>((done) => opens.push(done)), { first: true })
	);
	for (let i = 0; i < 6; i++)
		expect(await send(codes[0])).toMatchObject({ status: 503, data: { error: m.auth_busy() } });
	while (hashLoad().running) {
		opens.shift()?.();
		await new Promise((r) => setTimeout(r, 0));
	}
	await Promise.all(full);
	expect(db.select().from(secondFactorLock).all()).toEqual([]);

	// a wrong one counts; the right one still signs in
	expect(await send('aaaa-aaaa')).toEqual({ error: m.auth_code_invalid() });
	expect(db.select().from(secondFactorLock).all()).toHaveLength(1);
	await expect(send(codes[0])).rejects.toMatchObject({ status: 303 });
	expect(db.select().from(session).all()).toHaveLength(1);
	expect(db.select().from(secondFactorLock).all()).toEqual([]);
	expect(db.select().from(loginAttempt).all()).toEqual([]);
});
