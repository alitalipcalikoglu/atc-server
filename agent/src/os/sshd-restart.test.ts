// audit 2026-12-23: after a port change the answer named the port of the settings file, never
// asked whether SSH listened there; a way back whose first step failed left SSH stopped; the
// firewall rule added for a port SSH never moved to stayed open
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';

const os = vi.hoisted(() => ({
	calls: [] as string[],
	/** ports something listens on */
	listening: new Set<number>(),
	/** commands that fail, by a part of their line */
	failing: [] as string[]
}));
vi.mock('../exec.ts', () => ({
	exec: (cmd: string, args: string[]) => {
		const line = `${cmd} ${args.join(' ')}`;
		os.calls.push(line);
		if (os.failing.some((f) => line.includes(f)))
			return Promise.reject(new AgentError('exec_failed', `${line} failed`));
		if (cmd === 'ss') {
			const port = Number(/:(\d+)$/.exec(line)?.[1]);
			return Promise.resolve({
				code: 0,
				stdout: os.listening.has(port) ? 'LISTEN 0 128' : '',
				stderr: ''
			});
		}
		return Promise.resolve({ code: 0, stdout: '', stderr: '' });
	}
}));
vi.mock('./index.ts', () => ({
	platform: () => ({ ssh: { unit: 'ssh.service', socket: 'ssh.socket', runtimeDir: '/run/sshd' } })
}));
vi.mock('./units.ts', () => ({ forgetStarts: () => Promise.resolve() }));
vi.mock('../log.ts', () => ({ log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const { restartSsh, restartSshOrGoBack, openSshPort, LISTEN_WAIT, SSH_RULE } =
	await import('./sshd.ts');

beforeEach(() => {
	os.calls.length = 0;
	os.listening = new Set([22]);
	os.failing.length = 0;
	LISTEN_WAIT.ms = 20;
	LISTEN_WAIT.everyMs = 5;
});

describe('a restart of SSH after its port changed', () => {
	it('is done when SSH listens on the new port', async () => {
		os.listening.add(2222);
		await restartSsh(true, 2222);
		expect(os.calls).toContain('systemctl restart ssh.service');
	});

	it('fails when nothing listens there, whatever the settings say', async () => {
		await expect(restartSsh(true, 2222)).rejects.toMatchObject({
			message: 'SSH does not listen on port 2222 after its restart',
			detail: { reason: 'ssh_not_listening', port: 2222 }
		});
	});

	it('goes back to the earlier settings then, and says why the change failed', async () => {
		const restore = vi.fn(() => Promise.resolve());
		await expect(restartSshOrGoBack(true, restore, 2222)).rejects.toThrow(
			'SSH does not listen on port 2222 after its restart'
		);
		expect(restore).toHaveBeenCalledOnce();
		// started again with the settings that worked
		expect(os.calls.filter((c) => c === 'systemctl restart ssh.service')).toHaveLength(2);
	});

	it('starts SSH all the same when the settings cannot be put back, and tells both', async () => {
		const restore = () => Promise.reject(new Error('read-only file system'));
		const e = await restartSshOrGoBack(true, restore, 2222).catch((err: unknown) => err);
		expect((e as AgentError).message).toBe(
			'SSH does not listen on port 2222 after its restart; and not put back: the SSH settings (read-only file system)'
		);
		expect(os.calls.filter((c) => c === 'systemctl restart ssh.service')).toHaveLength(2);
	});

	it('says that SSH is down when it starts with neither', async () => {
		os.failing.push('restart ssh.service');
		await expect(restartSshOrGoBack(false, () => Promise.resolve())).rejects.toMatchObject({
			detail: { reason: 'ssh_down' }
		});
	});
});

describe('the firewall rule of the port SSH moves to', () => {
	type Rule = { num: number; to: string; comment: string | null };
	const firewall = (rules: Rule[], active = true) => {
		const fw = {
			rules,
			status: () =>
				Promise.resolve({
					active,
					defaultIncoming: 'deny',
					rules: fw.rules.map((r) => ({
						...r,
						action: 'ALLOW',
						direction: 'IN',
						from: 'Anywhere',
						v6: false
					}))
				}),
			allow: (port: number, comment: string) => {
				if (!fw.rules.some((r) => r.to === `${port}/tcp` && r.comment === comment))
					fw.rules.push({ num: fw.rules.length + 1, to: `${port}/tcp`, comment });
				return Promise.resolve();
			},
			remove: (num: number) => {
				fw.rules = fw.rules.filter((r) => r.num !== num).map((r, i) => ({ ...r, num: i + 1 }));
				return Promise.resolve();
			}
		};
		return fw;
	};
	const none = () => Promise.resolve();

	it('goes again when SSH does not move there', async () => {
		const fw = firewall([{ num: 1, to: '22/tcp', comment: null }]);
		const shut = await openSshPort(2222, none, fw as never);
		expect(fw.rules.map((r) => r.to)).toEqual(['22/tcp', '2222/tcp']);
		await shut();
		expect(fw.rules.map((r) => r.to)).toEqual(['22/tcp']);
	});

	it('stays when it was there before the change', async () => {
		const fw = firewall([
			{ num: 1, to: '22/tcp', comment: null },
			{ num: 2, to: '2222/tcp', comment: SSH_RULE }
		]);
		const shut = await openSshPort(2222, none, fw as never);
		await shut();
		expect(fw.rules.map((r) => r.to)).toEqual(['22/tcp', '2222/tcp']);
	});

	it('has nothing to take away while the firewall is off', async () => {
		const fw = firewall([], false);
		const shut = await openSshPort(2222, none, fw as never);
		await shut();
		expect(fw.rules).toEqual([]);
	});
});
