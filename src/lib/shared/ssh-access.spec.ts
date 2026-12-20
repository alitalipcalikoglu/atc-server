import { describe, expect, it } from 'vitest';
import { locksOut, whoCanEnter, type SshAccess } from './ssh-access.js';

const access = (over: Partial<SshAccess> = {}): SshAccess => ({
	permitRootLogin: 'prohibit-password',
	passwordAuthentication: true,
	pubkeyAuthentication: true,
	admins: [
		{ name: 'root', key: true, password: true },
		{ name: 'ops', key: false, password: true }
	],
	...over
});

describe('who can enter over SSH', () => {
	it('follows the settings for root and for the others', () => {
		expect(whoCanEnter(access())).toEqual(['root', 'ops']);
		// regression (audit): root counted as able to enter with root login off
		expect(whoCanEnter(access({ permitRootLogin: 'no' }))).toEqual(['ops']);
		expect(whoCanEnter(access({ permitRootLogin: 'no', passwordAuthentication: false }))).toEqual(
			[]
		);
		const noKeys = [{ name: 'root', key: false, password: true }];
		expect(whoCanEnter(access({ admins: noKeys }))).toEqual([]);
		expect(whoCanEnter(access({ admins: noKeys, permitRootLogin: 'yes' }))).toEqual(['root']);
		expect(whoCanEnter(access({ pubkeyAuthentication: false }))).toEqual(['ops']);
		expect(whoCanEnter(access({ admins: [{ name: 'ops', key: false, password: false }] }))).toEqual(
			[]
		);
	});

	it('sees a change that shuts out the last one', () => {
		const onlyOps = access({ permitRootLogin: 'no' });
		expect(locksOut(onlyOps, { passwordAuthentication: false })).toBe(true);
		expect(locksOut(onlyOps, { removeAdmin: 'ops' })).toBe(true);
		expect(locksOut(access(), { removeAdmin: 'ops' })).toBe(false);
		expect(locksOut(access({ passwordAuthentication: false }), { loseKey: 'root' })).toBe(true);
		expect(locksOut(access(), { loseKey: 'root' })).toBe(false);
	});

	it('refuses nothing on a server nobody could enter before', () => {
		const shut = access({ permitRootLogin: 'no', passwordAuthentication: false });
		expect(locksOut(shut, { removeAdmin: 'ops' })).toBe(false);
	});
});
