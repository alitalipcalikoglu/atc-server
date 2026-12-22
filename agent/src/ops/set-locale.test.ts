import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';

const host = vi.hoisted(() => ({ refusals: [] as string[], sets: 0 }));
vi.mock('../exec.ts', async (orig) => ({
	...(await orig<typeof import('../exec.ts')>()),
	exec: (_cmd: string, args: string[]) => {
		if (args[0] === 'set-locale') {
			host.sets++;
			const stderr = host.refusals.shift();
			if (stderr)
				return Promise.reject(
					new AgentError('exec_failed', 'localectl exited with 1', { code: 1, stderr })
				);
		}
		return Promise.resolve({ code: 0, stdout: 'C.UTF-8\n', stderr: '' });
	}
}));
const { callOp } = await import('./op-call.ts');
await import('./host-settings.ts');

// found by the operating system runs in CI (Debian 13): refused right after a package installation
describe('system.setLocale', () => {
	beforeEach(() => void (host.sets = 0));
	const set = () => callOp('system.setLocale', { locale: 'C.UTF-8' });

	it('asks once more when access was denied', async () => {
		host.refusals = ['Failed to issue method call: Access denied\n'];
		expect(await set()).toEqual({ ok: true });
		expect(host.sets).toBe(2);
	});
	it('gives any other failure back at once', async () => {
		host.refusals = ['Invalid locale\n'];
		await expect(set()).rejects.toMatchObject({ code: 'exec_failed' });
		expect(host.sets).toBe(1);
	});
});
