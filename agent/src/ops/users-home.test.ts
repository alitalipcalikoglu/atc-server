// audit 2026-12-23: an account was deleted with `userdel --remove` under a time limit; cut off, a
// large home folder was left half removed. The folder is checked first and removed after the account.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { removableHome } from './users.ts';

const base = mkdtempSync(join(tmpdir(), 'atc-home-'));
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
});
