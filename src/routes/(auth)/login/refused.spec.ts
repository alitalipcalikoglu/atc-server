import { beforeEach, describe, expect, it, vi } from 'vitest';

type Result = { ok: boolean; lockedFor?: number; refused?: boolean };
const state = vi.hoisted<{ result: Result; lines: string[] }>(() => ({
	result: { ok: false },
	lines: []
}));
vi.mock('#lib/server/auth/login.js', () => ({
	attemptPassword: () => Promise.resolve(state.result),
	completeLogin: () => true,
	setPendingLogin: () => undefined
}));
vi.mock('#lib/server/auth/users.js', () => ({
	getUserByUsername: (name: string) => (name === 'admin' ? { username: 'admin' } : undefined),
	isSetupDone: () => true
}));
vi.mock('#lib/server/platform/audit-guest.js', () => ({
	auditGuest: (actor: string, action: string, detail: unknown, ip: string) =>
		state.lines.push(`line ${actor} ${action} ${JSON.stringify(detail)} ${ip}`),
	countGuest: (action: string, ip: string) => state.lines.push(`count ${action} ${ip}`)
}));

const { actions } = await import('./+page.server.js');

const post = (username: string) =>
	actions.default({
		request: new Request('https://panel.test/login', {
			method: 'POST',
			body: new URLSearchParams({ username, password: 'x' })
		}),
		cookies: {},
		getClientAddress: () => '203.0.113.7'
	} as unknown as Parameters<typeof actions.default>[0]);

beforeEach(() => {
	state.lines = [];
});

// audit 2026-12-23: an attempt that was refused unseen (its address or name locked) wrote a line of
// the audit log each time; a bot that went on trying filled the disk
describe('what the sign-in page writes down', () => {
	it('only counts an attempt that the lock refused', async () => {
		state.result = { ok: false, lockedFor: 600, refused: true };
		expect(await post('admin')).toMatchObject({ values: { username: 'admin' } });
		expect(state.lines).toEqual(['count auth.login.fail 203.0.113.7']);
	});

	it('writes a line for a wrong password, without a name that is no account', async () => {
		state.result = { ok: false };
		await post('admin');
		await post('hunter2');
		state.result = { ok: false, lockedFor: 600 };
		await post('admin');
		expect(state.lines).toEqual([
			'line admin auth.login.fail {"locked":false,"known":true} 203.0.113.7',
			'line unknown auth.login.fail {"locked":false,"known":false} 203.0.113.7',
			'line admin auth.login.fail {"locked":true,"known":true} 203.0.113.7'
		]);
	});
});
