import { describe, expect, it } from 'vitest';
import {
	fstabErrors,
	fstabWithQuota,
	hasUserQuota,
	parseRepquotaCsv,
	userQuotaOn
} from './quota.ts';

describe('user quota helpers', () => {
	it('adds journaled user quota to the line of the mount and leaves the rest alone', () => {
		const fstab = [
			'# / was on /dev/sda2 during curtin installation',
			'/dev/disk/by-uuid/b852 / ext4 defaults 0 1',
			'UUID=ab12  /boot   ext4   errors=remount-ro 0 2',
			'/swap.img\tnone\tswap\tsw\t0\t0',
			''
		].join('\n');
		const root = fstabWithQuota(fstab, '/')!;
		expect(root.split('\n')[1]).toBe(
			'/dev/disk/by-uuid/b852 / ext4 defaults,usrjquota=aquota.user,jqfmt=vfsv1 0 1'
		);
		expect(root.split('\n').filter((_, i) => i !== 1)).toEqual(
			fstab.split('\n').filter((_, i) => i !== 1)
		);
		expect(fstabWithQuota(fstab, '/boot')!.split('\n')[2]).toBe(
			'UUID=ab12  /boot   ext4   errors=remount-ro,usrjquota=aquota.user,jqfmt=vfsv1 0 2'
		);
		// twice is once
		expect(fstabWithQuota(root, '/')).toBe(root);
		// a mount fstab does not hold cannot keep the option across a reboot
		expect(fstabWithQuota(fstab, '/srv')).toBeNull();
		expect(fstabWithQuota('# / ext4 defaults 0 1\n', '/')).toBeNull();
	});
	// 2026-12-25: a disk of the server that was not there any more kept limits from being switched on
	it('takes the errors of an fstab with their mounts, and no warnings', () => {
		const text = [
			'/',
			'   [W] cannot detect on-disk filesystem type',
			'/mnt/old',
			'   [E] unreachable on boot required source: LABEL=OLD',
			'none',
			'   [W] non-bind mount source /swapfile2 is a directory or regular file',
			'',
			'0 parse errors, 1 error, 2 warnings'
		].join('\n');
		expect(fstabErrors(text)).toEqual(['/mnt/old: unreachable on boot required source: LABEL=OLD']);
		expect(fstabErrors('Success, no errors or warnings detected')).toEqual([]);
		expect(fstabErrors('1 parse error, 0 errors, 0 warnings')).toEqual(['1 lines cannot be read']);
	});

	it('knows every spelling of user quota in mount options', () => {
		expect(hasUserQuota('rw,relatime,jqfmt=vfsv1,usrjquota=aquota.user')).toBe(true);
		expect(hasUserQuota('rw,usrquota')).toBe(true);
		expect(hasUserQuota('rw,relatime')).toBe(false);
		expect(hasUserQuota('rw,grpquota')).toBe(false);
	});
	it('reads usage and limits from repquota and quotaon', () => {
		const csv = [
			'User,BlockStatus,FileStatus,BlockUsed,BlockSoftLimit,BlockHardLimit,BlockGrace,FileUsed,FileSoftLimit,FileHardLimit,FileGrace',
			'root,ok,ok,20,0,0,,2,0,0,',
			'app-shop,ok,ok,10240,0,10240,,3,0,0,'
		].join('\n');
		expect(parseRepquotaCsv(csv)).toEqual({
			root: { usedKb: 20, limitKb: 0, files: 2 },
			'app-shop': { usedKb: 10240, limitKb: 10240, files: 3 }
		});
		expect(parseRepquotaCsv('')).toEqual({});
		const p = (state: string) =>
			`group quota on / (/dev/sda2) is off\nuser quota on / (/dev/sda2) is ${state}\nproject quota on / (/dev/sda2) is off\n`;
		expect(userQuotaOn(p('on'))).toBe(true);
		expect(userQuotaOn(p('off'))).toBe(false);
	});
});
