import { beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ passwd: '', group: '', reads: 0 }));
vi.mock('node:fs/promises', async (actual) => {
	const real = await actual<typeof import('node:fs/promises')>();
	return {
		...real,
		readFile: (path: string, ...rest: never[]) => {
			if (path === '/etc/passwd') {
				host.reads++;
				return Promise.resolve(host.passwd);
			}
			return path === '/etc/group' ? Promise.resolve(host.group) : real.readFile(path, ...rest);
		}
	};
});

import { invalidateIds, resolveGroup, resolveUser } from '../account-ids.ts';

beforeEach(() => {
	invalidateIds();
	host.reads = 0;
	host.passwd = 'root:x:0:0:root:/root:/bin/bash\nali:x:1000:1000::/home/ali:/bin/bash\n';
	host.group = 'root:x:0:\nali:x:1000:\n';
});

// system test of 1.62.3: an account that `useradd` had made a moment before was "not found" for as
// long as the lists were remembered
describe('the number of an account or a group', () => {
	it('is remembered, and a number is taken as it is', async () => {
		expect(await resolveUser('ali')).toBe(1000);
		expect(await resolveUser('ali')).toBe(1000);
		expect(await resolveGroup('ali')).toBe(1000);
		expect(await resolveUser('4242')).toBe(4242);
		expect(host.reads).toBe(1);
	});

	it('is looked up again when the remembered lists do not have the name', async () => {
		expect(await resolveUser('ali')).toBe(1000);
		host.passwd += 'veli:x:1001:1001::/home/veli:/bin/bash\n';
		host.group += 'veli:x:1001:\n';
		expect(await resolveUser('veli')).toBe(1001);
		expect(await resolveGroup('veli')).toBe(1001);
		expect(host.reads).toBe(2);
	});

	it('says "not found" after one more look, not after every one of them', async () => {
		await expect(resolveUser('nobody-here')).rejects.toMatchObject({ code: 'not_found' });
		// the lists were read for this question: once
		expect(host.reads).toBe(1);
		await expect(resolveGroup('nobody-here')).rejects.toMatchObject({ code: 'not_found' });
		expect(host.reads).toBe(2);
	});
});
