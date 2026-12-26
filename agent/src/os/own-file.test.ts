import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile, lstat } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readOwnFile, rewriteOwnFile } from './own-file.ts';

const me = { uid: process.getuid!(), gid: process.getgid!() };
let home: string;
beforeEach(async () => {
	home = await mkdtemp(join(tmpdir(), 'own-file-'));
});
afterEach(() => rm(home, { recursive: true, force: true }));

describe('rewriteOwnFile', () => {
	it('makes the folder and the file, and appends to what is there', async () => {
		await rewriteOwnFile(`${home}/.ssh`, 'authorized_keys', me, (old) => old + 'one\n');
		await rewriteOwnFile(`${home}/.ssh`, 'authorized_keys', me, (old) => old + 'two\n');
		expect(await readFile(`${home}/.ssh/authorized_keys`, 'utf8')).toBe('one\ntwo\n');
		expect((await stat(`${home}/.ssh`)).mode & 0o777).toBe(0o700);
		expect((await stat(`${home}/.ssh/authorized_keys`)).mode & 0o777).toBe(0o600);
	});

	// review (whole-project analysis): root followed `~/.ssh -> /etc` and made the target the account's
	it('leaves a folder alone that the name only links to', async () => {
		const elsewhere = `${home}/etc`;
		await mkdir(elsewhere, { mode: 0o755 });
		await symlink(elsewhere, `${home}/.ssh`);
		await expect(
			rewriteOwnFile(`${home}/.ssh`, 'authorized_keys', me, () => 'key\n')
		).rejects.toMatchObject({ code: 'forbidden' });
		expect((await stat(elsewhere)).mode & 0o777).toBe(0o755);
		await expect(stat(`${elsewhere}/authorized_keys`)).rejects.toThrow();
	});

	it('leaves a file alone that the name only links to', async () => {
		const shadow = `${home}/shadow`;
		await writeFile(shadow, 'secret\n', { mode: 0o640 });
		await mkdir(`${home}/.ssh`);
		await symlink(shadow, `${home}/.ssh/authorized_keys`);
		await expect(
			rewriteOwnFile(`${home}/.ssh`, 'authorized_keys', me, (old) => old + 'key\n')
		).rejects.toMatchObject({ code: 'forbidden' });
		expect(await readFile(shadow, 'utf8')).toBe('secret\n');
		expect((await stat(shadow)).mode & 0o777).toBe(0o640);
		expect((await lstat(`${home}/.ssh/authorized_keys`)).isSymbolicLink()).toBe(true);
	});

	it('writes nothing when the change is refused', async () => {
		await rewriteOwnFile(`${home}/.ssh`, 'authorized_keys', me, () => 'one\n');
		await expect(
			rewriteOwnFile(`${home}/.ssh`, 'authorized_keys', me, () => {
				throw new Error('already there');
			})
		).rejects.toThrow('already there');
		expect(await readFile(`${home}/.ssh/authorized_keys`, 'utf8')).toBe('one\n');
	});
});

// quality review 2026-12-26: root read the key files of every account by name
describe('readOwnFile', () => {
	const file = () => `${home}/authorized_keys`;
	it("reads the account's file, through a link as well, and nothing where there is none", async () => {
		expect(await readOwnFile(file(), me.uid)).toBe('');
		await writeFile(`${home}/dotfiles`, 'one\n');
		await symlink(`${home}/dotfiles`, file());
		expect(await readOwnFile(file(), me.uid)).toBe('one\n');
	});

	// security review 2026-12-27: only the size the file names was looked at
	it('takes no more than a list of keys can be, and rewrites no such file', async () => {
		await writeFile(file(), 'x'.repeat(1024 * 1024 + 1));
		expect(await readOwnFile(file(), me.uid)).toBe('');
		await expect(rewriteOwnFile(home, 'authorized_keys', me, () => 'key\n')).rejects.toMatchObject({
			code: 'forbidden'
		});
		expect((await stat(file())).size).toBe(1024 * 1024 + 1);
	});

	it('does not wait at a pipe, and takes no file of somebody else or without an end', async () => {
		execFileSync('mkfifo', [file()]);
		expect(await readOwnFile(file(), me.uid)).toBe('');
		await rm(file());
		await symlink('/dev/zero', file());
		expect(await readOwnFile(file(), me.uid)).toBe('');
		await rm(file());
		await writeFile(file(), 'one\n');
		// the SSH server takes a file of root's as well, but of no third account
		expect(await readOwnFile(file(), me.uid + 1)).toBe(me.uid === 0 ? 'one\n' : '');
	});
});
