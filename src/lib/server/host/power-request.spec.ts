import { describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({
	reboot: vi.fn(() => Promise.resolve()),
	powerOff: vi.fn(() => Promise.resolve())
}));
vi.mock('#lib/server/host/system.js', async (actual) => ({ ...(await actual<object>()), ...host }));
vi.mock('#lib/server/auth/guard.js', async (actual) => ({
	...(await actual<object>()),
	requireSudo: () => undefined
}));
vi.mock('#lib/server/platform/audit.js', () => ({ audit: () => undefined }));
import { claimDatabase } from '#lib/server/databases/holds.js';
import { handleChanges } from '#lib/server/platform/new-work.js';
import { rebootAction } from './system-settings-actions.js';

/** The request as the server takes it: through the hook that counts what is under way. */
async function press(answer: (r: unknown) => void, meanwhile?: () => Promise<unknown>) {
	const event = {
		request: new Request('http://panel.test/server?/reboot', {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: ''
		}),
		url: new URL('http://panel.test/server?/reboot'),
		route: { id: '/(app)/server' },
		locals: { user: { id: 1, username: 'admin' } },
		getClientAddress: () => '127.0.0.1'
	} as never;
	await handleChanges({
		event,
		resolve: async () => {
			await meanwhile?.();
			answer(await rebootAction(event));
			return new Response();
		}
	});
}

// regression: the request for the restart counted as work under way, so every restart was refused
// with "work is running" while the list of background jobs was empty
describe('a restart asked for on the page', () => {
	it('does not count its own request as work it would cut', async () => {
		const answer = vi.fn();
		await press(answer);
		expect(answer.mock.calls[0]?.[0]).toMatchObject({ ok: true });
		expect(host.reboot).toHaveBeenCalledOnce();
	});

	it('still names a change of somebody else, and a database that is held', async () => {
		host.reboot.mockClear();
		const answer = vi.fn();
		await press(answer, () => {
			// a second request while the first is under way
			return press(answer);
		});
		// the one that came second saw the first; the first was alone again
		expect(answer.mock.calls.map(([r]) => (r as { ok: boolean }).ok)).toEqual([false, true]);
		const release = claimDatabase('shop', 'shared');
		await press(answer);
		release();
		expect(answer.mock.calls[2]?.[0]).toMatchObject({ ok: false });
		expect(host.reboot).toHaveBeenCalledOnce();
	});
});
