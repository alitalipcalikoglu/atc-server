// regression: an administrator went on with the shell another one had left, scrollback and all, and
// the audit log knew only the one who had opened it
import { beforeEach, expect, it, vi } from 'vitest';

const seen = vi.hoisted(() => ({ audits: [] as unknown[][] }));
vi.mock('#lib/server/auth/guard.js', () => ({ requireSudoApi: () => undefined }));
vi.mock('#lib/server/platform/audit.js', () => ({
	audit: (...args: unknown[]) => void seen.audits.push(args)
}));
vi.mock('#lib/server/host/terminal.js', () => ({
	openShells: () =>
		Promise.resolve([
			{ id: 'mine', user: 'root', by: 'ali' },
			{ id: 'theirs', user: 'root', by: 'veli' },
			{ id: 'unknown', user: 'root', by: null }
		])
}));
const { POST } = await import('./+server.js');

const ask = async (id: string, take = false): Promise<unknown> => {
	const res = await POST({
		request: new Request('http://panel.test/', {
			method: 'POST',
			body: JSON.stringify({ id, take })
		}),
		locals: { user: { id: 1, username: 'ali' }, session: {} },
		getClientAddress: () => '203.0.113.5'
	} as unknown as Parameters<typeof POST>[0]);
	return ((await res.json()) as { ok: boolean }).ok;
};
beforeEach(() => void (seen.audits = []));

it('goes on with a shell of its own, and leaves an ended one to the agent', async () => {
	expect(await ask('mine')).toBe(true);
	expect(await ask('ended')).toBe(true);
	expect(seen.audits).toEqual([]);
});

it('takes over the shell of another account only when asked to, and writes it down', async () => {
	expect(await ask('theirs')).toBe(false);
	expect(await ask('unknown')).toBe(false);
	expect(seen.audits).toEqual([]);
	expect(await ask('theirs', true)).toBe(true);
	expect(seen.audits).toEqual([
		['ali', 'terminal.takeover', 'root', { id: 'theirs', openedBy: 'veli' }, '203.0.113.5']
	]);
});
