import { beforeEach, expect, it, vi } from 'vitest';

const disk = vi.hoisted(() => ({ written: [] as string[], files: new Map<string, string>() }));
vi.mock('./files.ts', async (original) => ({
	...(await original<object>()),
	exists: (path: string) =>
		Promise.resolve(disk.files.has(path) || path.endsWith('unattended-upgrade')),
	read: (path: string) => Promise.resolve(disk.files.get(path) ?? ''),
	write: (path: string, text: string) => {
		disk.written.push(path);
		disk.files.set(path, text);
		return Promise.resolve();
	}
}));
const { patchesOn, PERIODIC_CONF, unattendedUpgrades } = await import('./unattended-upgrades.ts');

const DISTRIBUTION = '/etc/apt/apt.conf.d/20auto-upgrades';
beforeEach(() => {
	disk.written = [];
	disk.files = new Map([
		[DISTRIBUTION, 'APT::Periodic::Unattended-Upgrade "1";\n// of the owner\n']
	]);
});

// regression: the switch rewrote the distribution's file and took the administrator's values away
it('switches the daily patches in its own file and leaves the one of the distribution', async () => {
	const before = disk.files.get(DISTRIBUTION)!;
	for (const on of [false, true]) {
		await unattendedUpgrades.setEnabled(on);
		expect(patchesOn('', disk.files.get(PERIODIC_CONF)!, before)).toBe(on);
	}
	expect(new Set(disk.written)).toEqual(new Set([PERIODIC_CONF]));
	expect(disk.files.get(DISTRIBUTION)).toBe(before);
});
