import { afterEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({
	reboot: vi.fn(() => Promise.resolve()),
	running: [] as string[]
}));
vi.mock('#lib/server/host/system.js', async (actual) => ({
	...(await actual<object>()),
	reboot: host.reboot
}));
vi.mock('#lib/server/panel/update-wait.js', () => ({ runningWork: () => host.running }));
vi.mock('#lib/server/auth/guard.js', async (actual) => ({
	...(await actual<object>()),
	requireSudo: () => undefined
}));
vi.mock('#lib/server/platform/audit.js', () => ({ audit: () => undefined }));
import { dnsList, rebootAction } from './system-settings-actions.js';

describe('DNS servers typed by the user', () => {
	it('takes commas, spaces and lines, without doubles', () => {
		expect(dnsList(' 1.1.1.1, 8.8.8.8\n1.1.1.1 2606:4700::1111 ')).toEqual([
			'1.1.1.1',
			'8.8.8.8',
			'2606:4700::1111'
		]);
		expect(dnsList('  ')).toEqual([]);
	});
	it('refuses names, the local stub and too many', () => {
		for (const t of ['dns.google', '1.1.1', '127.0.0.53', '0.0.0.0', 'fe80::1%2'])
			expect(dnsList(t)).toBeNull();
		expect(dnsList('1.1.1.1 1.1.1.2 1.1.1.3 1.1.1.4 1.1.1.5')).toBeNull();
	});
});

// regression: a restart asked for while a backup or a package upgrade ran cut it without a word
describe('a restart of the server', () => {
	const ask = (fields: Record<string, string>) =>
		rebootAction({
			request: new Request('http://panel.test/server', {
				method: 'POST',
				headers: { 'content-type': 'application/x-www-form-urlencoded' },
				body: new URLSearchParams(fields).toString()
			}),
			locals: { user: { id: 1, username: 'admin' } },
			getClientAddress: () => '127.0.0.1'
		} as never);
	afterEach(() => {
		host.running = [];
		host.reboot.mockClear();
	});

	it('names the work it would cut, and cuts it only when told to', async () => {
		host.running = ['Yedekleme'];
		expect(await ask({})).toMatchObject({ ok: false, running: 'Yedekleme' });
		expect(host.reboot).not.toHaveBeenCalled();
		expect(await ask({ force: 'true' })).toMatchObject({ ok: true });
		expect(host.reboot).toHaveBeenCalledOnce();
	});

	it('asks nothing when nothing runs', async () => {
		expect(await ask({})).toMatchObject({ ok: true });
		expect(host.reboot).toHaveBeenCalledOnce();
	});
});
