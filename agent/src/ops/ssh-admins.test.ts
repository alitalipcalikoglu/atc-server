import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const DAY = 24 * 60 * 60_000;
const today = Math.floor(Date.now() / DAY);
const base = mkdtempSync(join(tmpdir(), 'atc-admins-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));
type Host = {
	files: Record<string, string>;
	/** What `sshd -T` says besides the defaults, by account. */
	sshd: Record<string, string>;
};
const host = vi.hoisted((): Host => ({ files: {}, sshd: {} }));
vi.mock('node:fs/promises', async (actual) => {
	const real = await actual<typeof import('node:fs/promises')>();
	return {
		...real,
		readFile: (path: string, ...rest: never[]) =>
			path in host.files ? Promise.resolve(host.files[path]) : real.readFile(path, ...rest)
	};
});
vi.mock('../os/sshd.ts', () => ({
	sshd: (args: string[]) => {
		const user = /user=([^,]+)/.exec(args.at(-1)!)![1]!;
		return host.sshd[user] === 'broken'
			? Promise.reject(new Error('sshd exited with 255'))
			: Promise.resolve({
					// each setting once, as sshd says it
					stdout: `usepam ${host.sshd[user] === 'usepam no' ? 'no' : 'yes'}\nstrictmodes yes\npubkeyauthentication yes\npasswordauthentication yes\nauthorizedkeysfile .ssh/authorized_keys .ssh/authorized_keys2\nauthenticationmethods any\n${host.sshd[user] ?? ''}`
				});
	}
}));
const { keysTaken, listed, sshAdmins, sshdLines, waysIn } = await import('./ssh-admins.ts');

const HASH = '$y$j9T$abc$def';
/** An administrator with a key and a password; `shadow`: the fields after the password. */
const admin = (shadow: string, password = HASH) => {
	host.files['/etc/shadow'] = `ops:${password}:${shadow}\n`;
};
beforeEach(() => {
	mkdirSync(join(base, 'ops/.ssh'), { recursive: true, mode: 0o700 });
	writeFileSync(join(base, 'ops/.ssh/authorized_keys'), 'key\n', { mode: 0o600 });
	host.sshd = {};
	host.files = {
		'/etc/passwd': `ops:x:${process.getuid!()}:1000::${join(base, 'ops')}:/bin/bash\n`,
		'/etc/group': 'sudo:x:27:ops\nops:x:1000:\nstaff:x:50:ops\n'
	};
	admin(`${today - 10}:0:99999:7:::`);
});
const ops = async () => (await sshAdmins(() => Promise.resolve(true)))[0];
const both = { name: 'ops', key: true, password: true };
const none = { name: 'ops', key: false, password: false };

// regression: an administrator whose account had expired was counted as one that can still get in,
// so the last one who really could was let go
describe('an administrator', () => {
	it('gets in with a key and a password until the account is past its day', async () => {
		expect(await ops()).toEqual(both);
		admin(`${today - 10}:0:99999:7::${today + 1}:`);
		expect(await ops()).toEqual(both);
		for (const day of [today, today - 1, 1]) {
			admin(`${today - 10}:0:99999:7::${day}:`);
			expect(await ops(), String(day)).toEqual(none);
		}
	});

	it('does not get in with a password that was not changed for too long', async () => {
		// 30 days, then 5 more in which it can still be changed at the sign-in
		admin(`${today - 33}:0:30:7:5::`);
		expect(await ops()).toEqual(both);
		admin(`${today - 36}:0:30:7:5::`);
		expect(await ops()).toEqual(none);
		// a new password is asked for, and the old one before it: a key alone does not do
		admin('0:0:99999:7:::');
		expect(await ops()).toEqual(both);
		admin('0:0:99999:7:::', '*');
		expect(await ops()).toEqual(none);
	});

	it('is kept out by the lists of sshd', async () => {
		for (const [lines, enters] of [
			['allowusers root\nallowusers deploy', false],
			['allowusers root\nallowusers o?s', true],
			['allowusers ops@10.0.0.*', true],
			['allowusers *\nallowusers !ops', false],
			['denyusers op*', false],
			['denyusers ops@10.0.0.1', true],
			['allowgroups ssh-users', false],
			['allowgroups staff', true],
			['allowgroups ops', true],
			['denygroups sudo', false]
		] as const) {
			host.sshd.ops = lines;
			expect(await ops(), lines).toEqual(enters ? both : none);
		}
	});

	it('gets in only by what sshd takes from this account', () => {
		for (const [lines, key, password] of [
			['pubkeyauthentication no', false, true],
			['passwordauthentication no', true, false],
			['authorizedkeysfile /etc/ssh/keys/%u', false, true],
			['authorizedkeysfile /home/%u/.ssh/authorized_keys', true, true],
			['authenticationmethods publickey', true, false],
			['authenticationmethods publickey,password', true, false],
			['authenticationmethods publickey keyboard-interactive:pam', true, true],
			['authenticationmethods gssapi-with-mic', false, false]
		] as const) {
			const name = lines.split(' ')[0]!;
			const rest = sshdLines(
				['pubkeyauthentication yes', 'passwordauthentication yes', lines]
					.filter((l, i) => i === 2 || !l.startsWith(name))
					.join('\n')
			);
			expect(waysIn(rest, { key: true, password: true }), lines).toEqual({ key, password });
		}
		// both are asked for and one is missing
		const two = sshdLines('authenticationmethods publickey,password');
		expect(waysIn(two, { key: false, password: true })).toEqual({ key: false, password: false });
	});

	it('is refused by sshd itself when the password is locked and PAM is off', async () => {
		admin(`${today}:0:99999:7:::`, `!${HASH}`);
		expect(await ops()).toEqual({ ...both, password: false });
		host.sshd.ops = 'usepam no';
		expect(await ops()).toEqual(none);
	});

	it('is counted by the account alone when sshd does not say its settings', async () => {
		host.sshd.ops = 'broken';
		expect(await ops()).toEqual(both);
	});

	it('has no use for a key file others may write to', async () => {
		const home = join(base, 'ops');
		const uid = process.getuid!();
		expect(await keysTaken(home, uid)).toBe(true);
		for (const at of ['', '.ssh', '.ssh/authorized_keys']) {
			chmodSync(join(home, at), 0o770);
			expect(await keysTaken(home, uid), at).toBe(false);
			chmodSync(join(home, at), 0o700);
		}
		expect(await keysTaken(home, uid + 1)).toBe(false);
		// a home folder reached by a link is judged where it is
		symlinkSync(home, join(base, 'link'));
		expect(await keysTaken(join(base, 'link'), uid)).toBe(true);
		expect(await keysTaken(join(base, 'nobody'), uid)).toBe(false);
	});
});

it('reads the lists of sshd line by line', () => {
	const lines = sshdLines('allowusers a\nallowusers b\nauthorizedkeysfile x y\n');
	expect(lines.get('allowusers')).toEqual(['a', 'b']);
	expect(lines.get('authorizedkeysfile')).toEqual(['x', 'y']);
	expect(listed(sshdLines(''), 'ops', [])).toBe(true);
});
