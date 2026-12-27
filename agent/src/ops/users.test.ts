import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({
	passwd: '',
	calls: [] as string[][],
	lastAdmin: null as string | null,
	/** Two administrators: the second one to go is refused. */
	onlyOneLeft: false,
	onRemove: undefined as (() => Promise<void>) | undefined,
	onUserdel: undefined as (() => void) | undefined
}));
vi.mock('node:fs/promises', async (actual) => {
	const real = await actual<typeof import('node:fs/promises')>();
	return {
		...real,
		readFile: (path: string, ...rest: never[]) =>
			path === '/etc/passwd' ? Promise.resolve(host.passwd) : real.readFile(path, ...rest)
	};
});
vi.mock('../exec.ts', () => ({
	exec: async (cmd: string, args: string[]) => {
		host.calls.push([cmd, ...args]);
		if (cmd === 'rm') await host.onRemove?.();
		if (cmd === 'userdel') {
			host.onUserdel?.();
			host.passwd = host.passwd.replace(new RegExp(`^${args.at(-1)}:.*\\n`, 'm'), '');
		}
		if (cmd === 'useradd')
			host.passwd += `${args.at(-1)}:x:998:997::${args[args.indexOf('--home-dir') + 1]}:/usr/sbin/nologin\n`;
		// pkill: 1 when nothing of the account runs any more
		return { code: cmd === 'pkill' ? 1 : 0, stdout: '', stderr: '' };
	}
}));
vi.mock('./quota.ts', () => ({
	dropQuota: (user: string) => Promise.resolve(void host.calls.push(['dropQuota', user]))
}));
vi.mock('./ssh.ts', () => ({
	keepSomebodyIn: ({ removeAdmin }: { removeAdmin: string }) =>
		removeAdmin === host.lastAdmin ||
		(host.onlyOneLeft && !(host.passwd.includes('ali:') && host.passwd.includes('veli:')))
			? Promise.reject(new Error('nobody could sign in'))
			: Promise.resolve()
}));

import { callOp } from './op-call.ts';
import './users.ts';
import { parsePasswd } from '../passwd.ts';

beforeEach(() => {
	host.calls = [];
	Object.assign(host, {
		lastAdmin: null,
		onlyOneLeft: false,
		onRemove: undefined,
		onUserdel: undefined
	});
	host.passwd =
		'root:x:0:0:root:/root:/bin/bash\nali:x:1000:1000:Ali,,,:/home/ali:/bin/bash\nnobody:x:65534:65534::/:/usr/sbin/nologin\nbroken line\n';
});

const account = {
	name: 'atc-app-shop',
	home: '/srv/apps/shop',
	shell: '/usr/sbin/nologin',
	system: true
} as const;

describe('users', () => {
	it('tells people from system accounts and skips broken lines', () => {
		expect(parsePasswd(host.passwd).map((u) => [u.name, u.system])).toEqual([
			['root', true],
			['ali', false],
			['nobody', true]
		]);
	});

	it('makes an account with its own group and gives back its ids', async () => {
		expect(await callOp('users.create', account)).toEqual({
			ok: true,
			uid: 998,
			gid: 997,
			homeMade: true
		});
		const [add] = host.calls;
		expect(add).toEqual(expect.arrayContaining(['useradd', '--system', '--user-group']));
		// a name is never read as an option
		expect(add!.slice(-2)).toEqual(['--', 'atc-app-shop']);
		// a limit the number's last owner left does not pass to the new account
		expect(host.calls).toContainEqual(['dropQuota', 'atc-app-shop']);
	});

	// review (whole-project analysis): git ran as the panel's account, which may talk to the root agent
	it('makes the account for Git once, in a group of its own', async () => {
		const { ensureGitUser } = await import('./users.ts');
		await ensureGitUser();
		await ensureGitUser();
		expect(host.calls).toHaveLength(1);
		expect(host.calls[0]).toEqual(
			expect.arrayContaining(['useradd', '--system', '--user-group', '--no-create-home', 'atc-git'])
		);
		expect(host.calls[0]).not.toContain('--groups');
	});

	it('refuses a name that is taken or belongs to the system', async () => {
		await expect(callOp('users.create', { ...account, name: 'ali' })).rejects.toThrow(/already/);
		for (const name of ['root', 'atc-panel', 'atc-git', 'caddy', 'sshd'])
			await expect(callOp('users.create', { ...account, name }), name).rejects.toThrow(/reserved/);
		expect(host.calls).toEqual([]);
	});

	it('ends the processes of an account before deleting it, the home only when asked', async () => {
		await callOp('users.delete', { name: 'ali', removeHome: false });
		// regression: the disk limit stayed with the number and went to the next account
		// regression: locked first, so that nothing new starts under the name meanwhile
		expect(host.calls).toEqual([
			['usermod', '--lock', '--expiredate', '1', '--', 'ali'],
			// regression: without the namespace the containers whose programs have the same number died too
			['pkill', '-KILL', '--ns', '1', '--nslist', 'pid', '-u', 'ali'],
			['dropQuota', 'ali'],
			['userdel', '--', 'ali']
		]);
		host.calls = [];
		// regression: the folder never goes with `userdel --remove`, which had a time limit
		await callOp('users.delete', { name: 'ali', removeHome: true });
		expect(host.calls[3]).toEqual(['userdel', '--', 'ali']);
		expect(host.calls.some((c) => c.includes('--remove'))).toBe(false);
	});

	it('touches nothing when the account is the last that can sign in, or reserved', async () => {
		host.lastAdmin = 'ali';
		await expect(callOp('users.delete', { name: 'ali', removeHome: true })).rejects.toThrow(
			/nobody could sign in/
		);
		await expect(callOp('users.delete', { name: 'root', removeHome: false })).rejects.toThrow(
			/reserved/
		);
		expect(host.calls).toEqual([]);
	});

	// regression: two administrators removed at once each counted on the other one being left
	it('takes one administrator away at a time', async () => {
		host.passwd += 'veli:x:1001:1001:Veli:/home/veli:/bin/bash\n';
		host.onlyOneLeft = true;
		const gone = await Promise.allSettled([
			callOp('users.delete', { name: 'ali', removeHome: false }),
			callOp('users.delete', { name: 'veli', removeHome: false })
		]);
		expect(gone.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
		expect(parsePasswd(host.passwd).map((u) => u.name)).toContain('veli');
	});

	// regression: an account made under the name while the old folder was still being removed lost
	// its files to that removal
	it('gives nobody the name or the folder of an account whose folder is still being removed', async () => {
		const base = realpathSync(mkdtempSync(join(tmpdir(), 'atc-users-')));
		const home = join(base, 'can');
		mkdirSync(home);
		host.passwd += `can:x:${process.getuid!()}:1002::${home}:/bin/bash\n`;
		let removed = () => {};
		host.onRemove = () => new Promise<void>((done) => (removed = done));
		const going = callOp('users.delete', { name: 'can', removeHome: true });
		await vi.waitFor(() => expect(host.calls.at(-1)![0]).toBe('rm'));
		// by the held folder, not by a path that may name another one by now
		expect(host.calls.at(-1)!.at(-1)).toMatch(/^\/proc\/\d+\/fd\/\d+\/can$/);
		for (const p of [
			{ ...account, name: 'can', home: join(base, 'new') },
			{ ...account, home },
			{ ...account, home: join(home, 'site') }
		])
			await expect(callOp('users.create', p)).rejects.toMatchObject({
				code: 'conflict',
				detail: { resource: home }
			});
		// others are not held up by it
		await callOp('users.create', { ...account, home: join(base, 'canan') });
		removed();
		expect(await going).toEqual({ ok: true });
		await callOp('users.create', { ...account, name: 'can', home });
		rmSync(base, { recursive: true, force: true });
	});

	it('leaves a folder that was put in the place of the one it judged', async () => {
		const base = realpathSync(mkdtempSync(join(tmpdir(), 'atc-users-')));
		const home = join(base, 'can');
		mkdirSync(home);
		host.passwd += `can:x:${process.getuid!()}:1002::${home}:/bin/bash\n`;
		host.onUserdel = () => {
			renameSync(home, join(base, 'old'));
			mkdirSync(home);
		};
		const r = (await callOp('users.delete', { name: 'can', removeHome: true })) as {
			warning?: string;
		};
		expect(r.warning).toContain('another folder is in its place');
		expect(host.calls.some(([cmd]) => cmd === 'rm')).toBe(false);
		rmSync(base, { recursive: true, force: true });
	});
});
