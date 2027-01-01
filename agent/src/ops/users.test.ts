import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({
	passwd: '',
	shadow: '',
	/** The command that fails, and whether it was done all the same. */
	fails: null as { cmd: string; arg?: string; done?: true } | null,
	calls: [] as string[][],
	/** How long each step that puts something right may take. */
	allowed: [] as number[],
	lastAdmin: null as string | null,
	/** Two administrators: the second one to go is refused. */
	onlyOneLeft: false,
	onRemove: undefined as (() => Promise<void>) | undefined,
	onUserdel: undefined as (() => void) | undefined,
	onUsermod: undefined as (() => void) | undefined
}));
vi.mock('node:fs/promises', async (actual) => {
	const real = await actual<typeof import('node:fs/promises')>();
	return {
		...real,
		readFile: (path: string, ...rest: never[]) =>
			path === '/etc/passwd'
				? Promise.resolve(host.passwd)
				: path === '/etc/shadow'
					? Promise.resolve(host.shadow)
					: real.readFile(path, ...rest)
	};
});
vi.mock('../exec.ts', () => ({
	exec: async (cmd: string, args: string[]) => {
		host.calls.push([cmd, ...args]);
		const { fails } = host;
		const failed = fails?.cmd === cmd && (!fails.arg || args.includes(fails.arg));
		if (cmd === 'usermod') host.onUsermod?.();
		if (failed && !fails.done) throw new Error(`${cmd} exited with 1`);
		if (cmd === 'rm') await host.onRemove?.();
		if (cmd === 'userdel') {
			host.onUserdel?.();
			host.passwd = host.passwd.replace(new RegExp(`^${args.at(-1)}:.*\\n`, 'm'), '');
		}
		if (failed) throw new Error(`${cmd} exited with 10`);
		if (cmd === 'useradd')
			host.passwd += `${args.at(-1)}:x:998:997::${args[args.indexOf('--home-dir') + 1]}:/usr/sbin/nologin\n`;
		// pkill: 1 when nothing of the account runs any more
		return { code: cmd === 'pkill' ? 1 : 0, stdout: '', stderr: '' };
	}
}));
vi.mock('../cancel.ts', async (actual) => {
	const real = await actual<typeof import('../cancel.ts')>();
	return {
		...real,
		cleanup: (fn: () => Promise<unknown>, ms = real.CLEANUP_MS) => {
			host.allowed.push(ms);
			return real.cleanup(fn, ms);
		}
	};
});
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
import { UNLIMITED_MS } from '../../../src/lib/shared/agent/protocol.ts';

beforeEach(() => {
	host.calls = [];
	Object.assign(host, {
		fails: null,
		shadow: 'ali:$y$j9T$a$b:20000:0:99999:7:::\n',
		lastAdmin: null,
		onlyOneLeft: false,
		onRemove: undefined,
		onUserdel: undefined,
		onUsermod: undefined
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
			['userdel', '--', 'ali'],
			// by the number: the name is gone
			['dropQuota', '1000']
		]);
		host.calls = [];
		// regression: the folder never goes with `userdel --remove`, which had a time limit
		await callOp('users.delete', { name: 'ali', removeHome: true });
		expect(host.calls).toContainEqual(['userdel', '--', 'ali']);
		expect(host.calls.some((c) => c.includes('--remove'))).toBe(false);
	});

	// regression: the removal had two minutes; the rest of a large folder was left to a number the next
	// account may get
	it('gives the removal of the home folder all the time it needs', async () => {
		const home = join(realpathSync(mkdtempSync(join(tmpdir(), 'atc-users-'))), 'ali');
		mkdirSync(home);
		const me = process.getuid!();
		host.passwd = host.passwd.replace(
			'ali:x:1000:1000:Ali,,,:/home/ali',
			`ali:x:${me}:${me}::${home}`
		);
		host.allowed = [];
		await callOp('users.delete', { name: 'ali', removeHome: true });
		expect(host.calls.some((c) => c[0] === 'rm')).toBe(true);
		expect(host.allowed).toEqual([UNLIMITED_MS]);
	});

	// regression: an account that could not be deleted stayed locked and expired, and nothing said so
	it('lets an account that could not be deleted in again as it was, and says so', async () => {
		const usermod = () => host.calls.filter(([cmd]) => cmd === 'usermod').at(-1);
		for (const [fields, back] of [
			['$y$j9T$a$b:20000:0:99999:7:::', ['--unlock', '--expiredate', '']],
			['$y$j9T$a$b:20000:0:99999:7::20900:', ['--unlock', '--expiredate', '20900']],
			['*:20000:0:99999:7:::', ['--unlock', '--expiredate', '']],
			// it was locked before, or cannot be unlocked: neither locked nor unlocked here
			['!$y$j9T$a$b:20000:0:99999:7:::', ['--expiredate', '']],
			[':20000:0:99999:7:::', ['--expiredate', '']]
		] as const)
			for (const cmd of ['pkill', 'userdel']) {
				host.shadow = `ali:${fields}\n`;
				host.fails = { cmd };
				await expect(
					callOp('users.delete', { name: 'ali', removeHome: false }),
					fields
				).rejects.toMatchObject({
					message: expect.stringContaining('it can sign in as before') as string,
					detail: { accountKept: { name: 'ali', shut: null } }
				});
				expect(usermod(), fields).toEqual(['usermod', ...back, '--', 'ali']);
			}
		// its disk limit was not touched
		expect(host.calls.some(([cmd]) => cmd === 'dropQuota')).toBe(false);
	});

	it('says that the account is left shut out when the way back fails too', async () => {
		host.fails = { cmd: 'usermod' };
		host.onUsermod = () => (host.shadow = 'ali:!$y$j9T$a$b:20000:0:99999:7::1:\n');
		await expect(callOp('users.delete', { name: 'ali', removeHome: false })).rejects.toMatchObject({
			message: expect.stringContaining('stays locked and expired') as string,
			detail: { accountKept: { name: 'ali', shut: 'usermod exited with 1' } }
		});
		// nothing was changed at all: nothing to say of a way back
		host.onUsermod = undefined;
		host.shadow = 'ali:$y$j9T$a$b:20000:0:99999:7:::\n';
		await expect(callOp('users.delete', { name: 'ali', removeHome: false })).rejects.toMatchObject({
			detail: { accountKept: { name: 'ali', shut: null } }
		});
	});

	it('counts an account that is gone as deleted, whatever userdel says besides', async () => {
		host.fails = { cmd: 'userdel', done: true };
		expect(await callOp('users.delete', { name: 'ali', removeHome: false })).toEqual({ ok: true });
		expect(host.calls.at(-1)).toEqual(['dropQuota', '1000']);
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
