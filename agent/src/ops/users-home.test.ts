// regression: an account was deleted with `userdel --remove` under a time limit; cut off, a
// large home folder was left half removed. The folder is checked first and removed after the account.
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ mounts: [] as string[], passwd: '' }));
vi.mock('../mounts.ts', async (original) => ({
	...(await original<object>()),
	mountPoints: () => Promise.resolve(['/', ...host.mounts])
}));
vi.mock('node:fs/promises', async (actual) => {
	const real = await actual<typeof import('node:fs/promises')>();
	return {
		...real,
		readFile: (path: string, ...rest: never[]) =>
			path === '/etc/passwd' ? Promise.resolve(host.passwd) : real.readFile(path, ...rest)
	};
});
import { removableHome } from './users.ts';

const base = realpathSync(mkdtempSync(join(tmpdir(), 'atc-home-')));
const me = process.getuid?.() ?? 0;

describe('the home folder that goes with a deleted account', () => {
	it("is the account's own folder, and nothing when there is none", async () => {
		const home = join(base, 'ali');
		mkdirSync(home);
		expect(await removableHome(home, 'no-such-account', me)).toBe(home);
		expect(await removableHome(join(base, 'gone'), 'no-such-account', me)).toBeNull();
	});

	it('is never a file, a folder of another account or one of the system', async () => {
		const file = join(base, 'file');
		writeFileSync(file, 'x');
		const refused = { code: 'conflict' };
		await expect(removableHome(file, 'no-such-account', me)).rejects.toMatchObject(refused);
		await expect(removableHome(join(base, 'ali'), 'no-such-account', me + 1)).rejects.toMatchObject(
			refused
		);
		// root lives in /root: no other account takes it along
		await expect(removableHome('/root', 'no-such-account', 0)).rejects.toMatchObject(refused);
		await expect(removableHome('/', 'no-such-account', 0)).rejects.toMatchObject(refused);
		await expect(removableHome('/etc', 'no-such-account', 0)).rejects.toMatchObject(refused);
	});

	// regression: with `/home` a link to another disk, the checks looked at the path as written
	it('is judged where it really is', async () => {
		const disk = join(base, 'disk');
		mkdirSync(join(disk, 'veli'), { recursive: true });
		symlinkSync(disk, join(base, 'homes'));
		const written = join(base, 'homes/veli');
		expect(await removableHome(written, 'veli', me)).toBe(join(disk, 'veli'));

		host.mounts = [join(disk, 'veli/films')];
		await expect(removableHome(written, 'veli', me)).rejects.toThrow(/a disk is mounted/);
		host.mounts = [];
		for (const home of [join(disk, 'veli'), join(disk, 'veli/site'), written]) {
			host.passwd = `ayse:x:1001:1001::${home}:/bin/bash\n`;
			await expect(removableHome(written, 'veli', me), home).rejects.toThrow(/ayse lives there/);
		}
		host.passwd = '';
		symlinkSync('/', join(base, 'top'));
		await expect(removableHome(join(base, 'top/etc'), 'veli', 0)).rejects.toThrow(/of the system/);
	});
});
