import * as OTPAuth from 'otpauth';
import { expect, it, vi } from 'vitest';
import * as m from '#lib/paraglide/messages.js';
import type { Actions } from '../../../routes/(app)/settings/$types';
import type { Db } from '../db/index.js';

const state = vi.hoisted((): { db: Db | null } => ({ db: null }));
vi.mock('#lib/server/db/index.js', async (orig) => ({
	...(await orig<typeof import('../db/index.js')>()),
	getDb: () => state.db
}));
vi.mock('#lib/server/auth/guard.js', () => ({ requireSudo: () => undefined }));
const told = vi.hoisted(() => [] as string[]);
vi.mock('#lib/server/auth/account-notices.js', async (orig) => ({
	...(await orig<typeof import('./account-notices.js')>()),
	tellAccountChange: (what: string, name: string) => void told.push(`${what} ${name}`)
}));
const { createDb, runMigrations } = await import('../db/index.js');
const { user } = await import('../db/schema.js');
const { getUserByUsername, verifySecondFactor } = await import('./users.js');
const { hashPassword, verifyHash } = await import('../security/password.js');
const { generateTotpSecret } = await import('../security/totp.js');
const { actions } = await import('../../../routes/(app)/settings/+page.server.js');

const PASSWORD = 'correct horse battery';
const send = (name: string, fields: Record<string, string> = {}) =>
	Promise.resolve(
		(actions as Actions)[name]({
			request: new Request('http://panel/settings', {
				method: 'POST',
				body: new URLSearchParams(fields)
			}),
			locals: { user: { id: 1, username: 'admin' }, session: { id: 's' } },
			getClientAddress: () => '::1'
		} as never)
	) as Promise<{ codes?: string[]; error?: string; saved?: true; fieldErrors?: object }>;

// regression: two changes at once both waited for their hashes and wrote; the later one won, and the
// recovery codes shown for the other were worth nothing
it('of two security changes at once one is made, the other says so', async () => {
	const db = (state.db = createDb(':memory:'));
	runMigrations(db);
	const at = new Date().toISOString();
	const passwordHash = await hashPassword(PASSWORD);
	db.insert(user).values({ username: 'admin', passwordHash, createdAt: at, updatedAt: at }).run();
	const now = () => getUserByUsername('admin', db)!;
	const good = async (codes: string[]) => await verifySecondFactor(now(), codes[0], db);

	const enable = () => {
		const secret = generateTotpSecret();
		const code = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) }).generate();
		return send('totpEnable', { secret, code });
	};
	for (const pair of [
		() => [enable(), enable()],
		() => [send('regenerateCodes'), send('regenerateCodes')]
	]) {
		const answers = await Promise.all(pair());
		const made = answers.filter((a) => a.codes);
		expect(made).toHaveLength(1);
		expect(answers.find((a) => !a.codes)?.error).toBe(m.settings_security_changed());
		expect(await good(made[0].codes!)).toBe('recovery');
	}

	// switched off while new codes were made: they do not come back to life
	const [codes] = await Promise.all([send('regenerateCodes'), send('totpDisable')]);
	expect(codes.error).toBe(m.settings_security_changed());
	expect(now()).toMatchObject({ totpEnabled: false, recoveryCodes: null });

	const change = (password: string) =>
		send('changePassword', { current: PASSWORD, password, confirm: password });
	const both = await Promise.all([
		change('first new pass phrase'),
		change('second new pass phrase')
	]);
	expect(both.filter((a) => a.saved)).toHaveLength(1);
	const kept = both[0].saved ? 'first new pass phrase' : 'second new pass phrase';
	expect(await verifyHash(now().passwordHash, kept)).toBe(true);
}, 60_000);

// regression: a stranger at an open session who switched two-step sign-in on with a phone of their own
// shut the owner out, and nobody was told; neither of new recovery codes and another name
it('tells of every change to how the account is signed in to', async () => {
	const db = (state.db = createDb(':memory:'));
	runMigrations(db);
	const at = new Date().toISOString();
	const passwordHash = await hashPassword(PASSWORD);
	db.insert(user).values({ username: 'admin', passwordHash, createdAt: at, updatedAt: at }).run();
	told.length = 0;
	const secret = generateTotpSecret();
	const code = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) }).generate();
	await send('totpEnable', { secret, code: '000' });
	expect(told).toEqual([]);
	await send('totpEnable', { secret, code });
	await send('regenerateCodes');
	await send('totpDisable');
	await send('changePassword', {
		current: PASSWORD,
		password: 'a new pass phrase',
		confirm: 'a new pass phrase'
	});
	await send('changeUsername', { username: 'ayse' });
	expect(told).toEqual([
		'twoStepOn admin',
		'recoveryCodes admin',
		'twoStepOff admin',
		'password admin',
		'username admin'
	]);
}, 60_000);

// regression: whoever had added a passkey of their own was still let in after the owner had done all
// that the notice said
it.each(['tr', 'en'] as const)('the notices name the passkeys (%s)', (locale) => {
	const passkey = { tr: 'geçiş anahtar', en: 'passkey' }[locale];
	expect(m.event_account_changed_body({ ip: '::1' }, { locale })).toContain(passkey);
	expect(m.event_account_signin_body({ ip: '::1', device: 'x' }, { locale })).toContain(passkey);
});
