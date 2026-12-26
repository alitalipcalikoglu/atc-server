// The accounts of the server as the Security page changes them: `chpasswd`, `gpasswd` and `sudo`
// are a stand-in that keeps who is in which group.
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Host = {
	calls: string[][];
	input: string[];
	/** name -> groups it is listed in */
	listed: Record<string, string[]>;
	/** name -> its main group */
	main: Record<string, string>;
	/** name -> what `sudo -l -U` prints */
	sudoers: Record<string, string>;
};
const host = vi.hoisted((): Host => ({ calls: [], input: [], listed: {}, main: {}, sudoers: {} }));
vi.mock('../exec.ts', () => ({
	exec: (cmd: string, args: string[], opts: { input?: string } = {}) => {
		host.calls.push([cmd, ...args]);
		if (opts.input !== undefined) host.input.push(opts.input);
		const name = cmd === 'gpasswd' ? args[1]! : args.at(-1)!;
		let stdout = '';
		if (cmd === 'id') {
			if (!(name in host.main)) return Promise.reject(new Error('id: no such user'));
			stdout = [host.main[name]!, ...(host.listed[name] ?? [])].join(' ') + '\n';
		} else if (cmd === 'gpasswd')
			host.listed[name] = (host.listed[name] ?? []).filter((g) => g !== args[2]);
		else if (cmd === 'sudo')
			stdout = host.sudoers[name] ?? `User ${name} is not allowed to run sudo on server.\n`;
		else if (cmd === 'sshd') return Promise.reject(new Error('no sshd here'));
		return Promise.resolve({ code: 0, stdout, stderr: '' });
	}
}));

// a server without sshd, whatever the machine of the test has: its accounts are managed too
vi.mock('../os/files.ts', async (actual) => ({
	...(await actual<typeof import('../os/files.ts')>()),
	hasProgram: (name: string) => Promise.resolve(name !== 'sshd')
}));

import { callOp } from './op-call.ts';
import { sudoEntries } from './user-access.ts';

beforeEach(() => {
	host.calls = [];
	host.input = [];
	host.listed = { ali: ['sudo', 'docker'], veli: ['admin', 'sudo'], cloud: ['sudo'] };
	host.main = { ali: 'ali', veli: 'veli', cloud: 'cloud', chief: 'sudo' };
	host.sudoers = {
		cloud:
			'Matching Defaults entries for cloud on server:\n    env_reset, mail_badpass\n\nUser cloud may run the following commands on server:\n    (ALL) NOPASSWD: ALL\n'
	};
});
const ran = (cmd: string) => host.calls.filter((c) => c[0] === cmd);

describe('the password of an account', () => {
	it('goes to chpasswd as one record', async () => {
		await callOp('users.setPassword', { name: 'ali', password: 'a long pass: phrase' });
		expect(host.input).toEqual(['ali:a long pass: phrase\n']);
	});
	// audit 2026-12-23: a line end in the password was a second record, root's as well
	it.each(['good-enough\nroot:mine-now-123', 'good-enough\rroot:x', 'good-enough\0tail'])(
		'is refused with a line end in it, before chpasswd is asked (%j)',
		async (password) => {
			await expect(callOp('users.setPassword', { name: 'ali', password })).rejects.toThrow();
			expect(ran('chpasswd')).toEqual([]);
		}
	);
	it('is not set for root here', async () => {
		await expect(
			callOp('users.setPassword', { name: 'root', password: 'long-enough-1' })
		).rejects.toMatchObject({ code: 'forbidden' });
		expect(ran('chpasswd')).toEqual([]);
	});
});

describe('taking the root right away from an account', () => {
	it('takes it out of the group that gives it', async () => {
		expect(await callOp('users.setSudo', { name: 'ali', sudo: false })).toEqual({ ok: true });
		expect(ran('gpasswd')).toEqual([['gpasswd', '-d', 'ali', 'sudo']]);
		expect(host.listed.ali).toEqual(['docker']);
	});
	// audit 2026-12-23: only the system's one group was left, `admin` and `wheel` gave the right on
	it('takes it out of every group that gives it', async () => {
		await callOp('users.setSudo', { name: 'veli', sudo: false });
		expect(ran('gpasswd').map((c) => c[3])).toEqual(['admin', 'sudo']);
		expect(host.listed.veli).toEqual([]);
	});
	it('says so when the right comes from the main group, which stays', async () => {
		await expect(callOp('users.setSudo', { name: 'chief', sudo: false })).rejects.toMatchObject({
			code: 'conflict',
			detail: { reason: 'still_admin', by: 'sudo' }
		});
	});
	it('says so when a rule of sudo itself still gives it', async () => {
		await expect(callOp('users.setSudo', { name: 'cloud', sudo: false })).rejects.toMatchObject({
			code: 'conflict',
			detail: { reason: 'still_admin', by: 'sudoers' }
		});
		// out of the group all the same: what could be taken was taken
		expect(host.listed.cloud).toEqual([]);
	});
	it('reads what sudo lets an account run, in any language', () => {
		expect(sudoEntries(host.sudoers.cloud!)).toEqual(['(ALL) NOPASSWD: ALL']);
		expect(sudoEntries('User ali is not allowed to run sudo on server.\n')).toEqual([]);
		expect(
			sudoEntries('ali kullanıcısı server üzerinde şunları çalıştırabilir:\n    (ALL : ALL) ALL\n')
		).toEqual(['(ALL : ALL) ALL']);
		expect(sudoEntries('')).toEqual([]);
	});
	it('says that an account is an administrator by any of the groups', async () => {
		expect((await callOp('users.groups', { name: 'veli' })).sudo).toBe(true);
		expect((await callOp('users.groups', { name: 'chief' })).sudo).toBe(true);
		host.listed.ali = ['docker'];
		expect((await callOp('users.groups', { name: 'ali' })).sudo).toBe(false);
		await expect(callOp('users.groups', { name: 'nobody-here' })).rejects.toMatchObject({
			code: 'not_found'
		});
	});
});
