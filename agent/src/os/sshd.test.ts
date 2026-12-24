import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';

const made = vi.hoisted((): string[] => []);
/** what the next runs of the program end with; an empty list is success */
const failures = vi.hoisted((): string[] => []);
const runs = vi.hoisted(() => ({ count: 0 }));
vi.mock('node:fs/promises', async (actual) => ({
	...(await actual<typeof import('node:fs/promises')>()),
	mkdir: (dir: string) => {
		made.push(dir);
		return Promise.resolve(undefined);
	}
}));
vi.mock('../exec.ts', () => ({
	exec: () => {
		runs.count++;
		const stderr = failures.shift();
		if (stderr === undefined) return Promise.resolve({ code: 0, stdout: 'port 22', stderr: '' });
		return Promise.reject(
			new AgentError('exec_failed', 'sshd exited with 255', { code: 255, stderr })
		);
	}
}));
vi.mock('./index.ts', () => ({
	platform: () => ({ ssh: { unit: 'ssh.service', socket: 'ssh.socket', runtimeDir: '/run/sshd' } })
}));
const { sshd } = await import('./sshd.ts');

const GONE = 'Missing privilege separation directory: /run/sshd\r\n';
beforeEach(() => {
	made.splice(0);
	failures.splice(0);
	runs.count = 0;
});

describe('sshd', () => {
	it('makes the folder of the service before the program runs', async () => {
		expect((await sshd(['-T'])).stdout).toBe('port 22');
		expect(made).toEqual(['/run/sshd']);
		expect(runs.count).toBe(1);
	});

	// regression (system test of Ubuntu 26.04, 2026-12-24): SSH restarted between the making of the
	// folder and the start of the program, its unit took the folder away and saving the settings
	// ended with "Missing privilege separation directory"
	it('makes the folder again and asks once more when it went in between', async () => {
		failures.push(GONE, GONE);
		expect((await sshd(['-t'])).stdout).toBe('port 22');
		expect(made).toEqual(['/run/sshd', '/run/sshd', '/run/sshd']);
		expect(runs.count).toBe(3);
	});

	it('gives up after the third time, and at once on any other failure', async () => {
		failures.push(GONE, GONE, GONE);
		await expect(sshd(['-t'])).rejects.toThrow('sshd exited with 255');
		expect(runs.count).toBe(3);
		runs.count = 0;
		failures.push('/etc/ssh/sshd_config line 3: Bad configuration option: Nope');
		await expect(sshd(['-t'])).rejects.toThrow('sshd exited with 255');
		expect(runs.count).toBe(1);
	});
});
