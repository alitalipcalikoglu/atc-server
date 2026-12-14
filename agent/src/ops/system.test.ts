import { describe, expect, it } from 'vitest';
import { cpuModel, parseMounts } from './system.ts';

describe('parseMounts', () => {
	it('keeps real filesystems and skips pseudo/snap mounts', () => {
		const text = [
			'proc /proc proc rw 0 0',
			'/dev/sda2 / ext4 rw,relatime 0 0',
			'tmpfs /run tmpfs rw 0 0',
			'/dev/loop0 /snap/core/1 squashfs ro 0 0',
			'/dev/sdb1 /mnt/data\\040disk xfs rw 0 0',
			'/dev/sda2 / ext4 rw 0 0'
		].join('\n');
		expect(parseMounts(text)).toEqual([
			{ device: '/dev/sda2', mount: '/', fstype: 'ext4' },
			{ device: '/dev/sdb1', mount: '/mnt/data disk', fstype: 'xfs' }
		]);
	});
});

describe('cpuModel', () => {
	it('prefers os.cpus(), then /proc/cpuinfo keys', () => {
		expect(cpuModel('Apple M2', '')).toBe('Apple M2');
		expect(cpuModel('', 'processor\t: 0\nmodel name\t: Cortex-A72\n')).toBe('Cortex-A72');
		expect(cpuModel(undefined, 'Hardware\t: BCM2711\n')).toBe('BCM2711');
		expect(cpuModel('', '')).toBe('unknown');
	});
});
