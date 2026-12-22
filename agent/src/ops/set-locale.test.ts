import { expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ calls: [] as string[][] }));
vi.mock('../exec.ts', async (orig) => ({
	...(await orig<typeof import('../exec.ts')>()),
	exec: (cmd: string, args: string[]) => {
		host.calls.push([cmd, ...args]);
		return Promise.resolve({ code: 0, stdout: 'C.UTF-8\n', stderr: '' });
	}
}));
const { callOp } = await import('./op-call.ts');
await import('./host-settings.ts');

// found by the operating system runs in CI: Debian 13 forbids localectl to change the language
it('sets the language with the tool of the system, never through localectl', async () => {
	expect(await callOp('system.setLocale', { locale: 'C.UTF-8' })).toEqual({ ok: true });
	expect(host.calls).toContainEqual(['update-locale', 'LANG=C.UTF-8']);
	expect(host.calls.flat()).not.toContain('set-locale');
});
