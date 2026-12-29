import { describe, expect, it } from 'vitest';
import { diskTarget, diskToForm } from './remote-disks.js';
import { diskFromForm } from '#lib/server/host/remote-disk-form.js';

const dav = { kind: 'webdav', name: 'bulut', url: 'https://h/dav', user: 'u', password: 'p' };
const ok = (form: Record<string, string>, stored = null as never) => {
	const r = diskFromForm(form, stored);
	if ('wrong' in r) throw new Error(r.wrong.join());
	return r.disk;
};

describe('remote disk form', () => {
	it('fills defaults, names the wrong fields', () => {
		expect(ok({ kind: 'smb', name: 'a', host: 'nas', share: 's', port: '' })).toMatchObject({
			port: 445,
			user: 'guest',
			uid: 0,
			readOnly: false
		});
		expect(diskFromForm({ kind: 'nfs', name: 'A b', host: '', path: 'x' }, null)).toEqual({
			wrong: ['name', 'host', 'path']
		});
	});
	it('keeps a blank secret, and drops stored secrets when the kind changes', () => {
		const stored = ok(dav);
		const same = ok({ ...dav, password: '', readOnly: 'true' }, stored as never);
		expect(same).toMatchObject({ password: 'p', readOnly: true });
		const other = diskFromForm(
			{ kind: 'sftp', auth: 'password', name: 'bulut', host: 'h', user: 'u', password: '' },
			stored
		);
		expect(other).toEqual({ wrong: ['password'] });
	});
	it('signs in to SFTP with the chosen secret only', () => {
		const base = { kind: 'sftp', name: 'a', host: 'h', user: 'u', password: 'p', privateKey: 'K' };
		expect(ok({ ...base, auth: 'key' })).toMatchObject({ password: '', privateKey: 'K' });
		expect(ok({ ...base, auth: 'password' })).toMatchObject({ password: 'p', privateKey: '' });
	});
	// regression: the key of an SFTP server was taken as it came on the first connection
	it('keeps the confirmed keys of an SFTP server for its address alone', () => {
		const key = `ssh-ed25519 ${'A'.repeat(60)}`;
		const base = { kind: 'sftp', auth: 'password', name: 'a', host: 'h', user: 'u', password: 'p' };
		const stored = ok({ ...base, hostKeys: `${key}\n${key}` });
		expect(stored).toMatchObject({ hostKeys: [key, key] });
		expect(ok({ ...base, readOnly: 'true' }, stored as never)).toMatchObject({
			hostKeys: [key, key]
		});
		for (const moved of [{ host: 'other' }, { host: 'h', port: '2222' }])
			expect(
				ok({ ...base, ...(moved as Record<string, string>) }, stored as never)
			).not.toHaveProperty('hostKeys');
		expect(diskToForm(stored).form).not.toHaveProperty('hostKeys');
	});
	it('never sends a secret back', () => {
		const { form, secrets } = diskToForm(ok(dav));
		expect(JSON.stringify(form)).not.toContain('"p"');
		expect(secrets).toEqual(['password']);
	});
	it('writes the address of each kind', () => {
		expect(diskTarget(ok(dav))).toBe('https://h/dav');
		expect(diskTarget(ok({ kind: 'nfs', name: 'a', host: 'n', path: '/e' }))).toBe('n:/e');
		expect(
			diskTarget(
				ok({
					kind: 's3',
					name: 'a',
					endpoint: 'https://s/',
					bucket: 'bkt',
					accessKey: 'a',
					secretKey: 's'
				})
			)
		).toBe('https://s/bkt');
	});
});
