import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
	cpuModel,
	fstabWithSwap,
	nextSwapFile,
	parseIpAddr,
	parseMounts,
	parseProcSwaps,
	swapOfServer,
	dmiValue,
	hostsWithName,
	parseTimedatectl
} from './system.ts';
import {
	listsOff,
	parseAutoReboot,
	parseAutoUpgrades,
	parseTimerNext,
	periodicConf,
	patchesOn,
	PERIODIC_CONF
} from '../os/unattended-upgrades.ts';
import { parseSupportDates } from '../os/distro-info.ts';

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

describe('parseMounts and the Docker folder', () => {
	// regression: only /var/lib/docker was skipped, so a moved data-root filled the disk list (and its
	// alerts) with one row per container
	it("leaves out what is mounted inside Docker's own folder, wherever it is", () => {
		const text = [
			'/dev/sdb1 /data/docker ext4 rw 0 0',
			'/dev/sdb1 /data/docker/plugins/x ext4 rw 0 0',
			'/dev/sdc1 /data/docker-backup ext4 rw 0 0',
			'/dev/sda2 /var/lib/docker/volumes ext4 rw 0 0'
		].join('\n');
		expect(parseMounts(text, '/data/docker').map((m) => m.mount)).toEqual([
			'/data/docker',
			'/data/docker-backup',
			'/var/lib/docker/volumes'
		]);
		expect(parseMounts(text).map((m) => m.mount)).not.toContain('/var/lib/docker/volumes');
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

describe('cpuModel on arm64', () => {
	it('maps implementer and part ids when no model name exists', () => {
		expect(cpuModel('', 'processor\t: 0\nCPU implementer\t: 0x41\nCPU part\t: 0xd0c\n')).toBe(
			'ARM Neoverse-N1'
		);
		expect(cpuModel('', 'CPU implementer\t: 0x61\nCPU part\t: 0x000\n')).toBe('Apple (aarch64)');
		expect(cpuModel('', 'Model\t: 0\nCPU implementer\t: 0x41\n')).toBe('ARM (aarch64)');
	});
	// regression: Node gives the word "unknown" on arm64 (a Parallels VM here), which was shown as
	// the model instead of what /proc/cpuinfo knows
	it('does not take the "unknown" Node reports for a model', () => {
		expect(cpuModel('unknown', 'CPU implementer\t: 0x41\nCPU part\t: 0xd0c\n')).toBe(
			'ARM Neoverse-N1'
		);
		expect(cpuModel('unknown', 'CPU implementer\t: 0x41\nCPU part\t: 0x000\n')).toBe(
			'ARM (aarch64)'
		);
	});
});

describe('parseTimedatectl', () => {
	it('maps the show output to keys', () => {
		const kv = parseTimedatectl(
			'Timezone=Europe/Istanbul\nNTP=yes\nNTPSynchronized=no\nTimeUSec=Tue 2026-12-15 01:26:34 UTC\n'
		);
		expect(kv.Timezone).toBe('Europe/Istanbul');
		expect(kv.NTP).toBe('yes');
		expect(kv.NTPSynchronized).toBe('no');
		expect(kv.TimeUSec).toBe('Tue 2026-12-15 01:26:34 UTC');
	});
});

describe('parseIpAddr', () => {
	it('keeps real interfaces with their global addresses and drops loopback and veth pairs', () => {
		const json = JSON.stringify([
			{ ifname: 'lo', link_type: 'loopback', operstate: 'UNKNOWN', addr_info: [] },
			{
				ifname: 'enp0s5',
				link_type: 'ether',
				operstate: 'UP',
				address: '00:1c:42:5f:a3:21',
				addr_info: [
					{ family: 'inet', local: '10.211.55.6', prefixlen: 24, scope: 'global' },
					{ family: 'inet6', local: 'fe80::1', prefixlen: 64, scope: 'link' },
					{ family: 'inet6', local: 'fdb2::1', prefixlen: 64, scope: 'global' }
				]
			},
			{ ifname: 'veth6da2e74', link_type: 'ether', operstate: 'UP', addr_info: [] }
		]);
		expect(parseIpAddr(json)).toEqual([
			{
				name: 'enp0s5',
				state: 'up',
				mac: '00:1c:42:5f:a3:21',
				ipv4: ['10.211.55.6/24'],
				ipv6: ['fdb2::1/64']
			}
		]);
		expect(parseIpAddr('nope')).toEqual([]);
	});
});

describe('replacing the swap file', () => {
	it('never reuses the name that is on, whatever the installer called it', () => {
		expect(nextSwapFile(null)).toBe('/swapfile');
		expect(nextSwapFile('/swap.img')).toBe('/swapfile');
		expect(nextSwapFile('/swapfile')).toBe('/swapfile2');
		expect(nextSwapFile('/swapfile2')).toBe('/swapfile');
	});
	it('swaps the fstab line and keeps every other one', () => {
		const other = '# /swap.img was here\nUUID=1 / ext4 defaults 0 1\nUUID=2 none swap sw 0 0';
		const fstab = `${other}\n/swap.img\tnone\tswap\tsw\t0\t0\n`;
		expect(fstabWithSwap(fstab, ['/swap.img', '/swapfile'], '/swapfile')).toBe(
			`${other}\n/swapfile none swap sw 0 0\n`
		);
		expect(fstabWithSwap(fstab, ['/swap.img', null], null)).toBe(`${other}\n`);
	});
});

// audit 2026-12-23: a new name of the server was not put into /etc/hosts
describe("the server's own name in /etc/hosts", () => {
	const hosts =
		'127.0.0.1\tlocalhost\n127.0.1.1\told.example.com old extra # set by the installer\n\n::1 ip6-localhost\n';
	it('replaces the old name on its line and keeps the rest of the file', () => {
		expect(hostsWithName(hosts, 'old', 'new')).toBe(
			'127.0.0.1\tlocalhost\n127.0.1.1\tnew extra # set by the installer\n\n::1 ip6-localhost\n'
		);
		expect(hostsWithName(hosts, 'old.example.com', 'web.example.org')).toContain(
			'127.0.1.1\tweb.example.org web extra # set by the installer'
		);
	});

	it('adds a line after the loopback one when none names the server', () => {
		expect(hostsWithName('127.0.0.1 localhost\n::1 ip6-localhost\n', 'old', 'new')).toBe(
			'127.0.0.1 localhost\n127.0.1.1\tnew\n::1 ip6-localhost\n'
		);
		expect(hostsWithName('', 'old', 'new')).toBe('127.0.1.1\tnew\n');
		// a line of 127.0.1.1 for something else is not the server's
		expect(hostsWithName('127.0.1.1 other\n', 'old', 'new')).toContain('127.0.1.1 other');
	});
});

// audit 2026-12-23: the switch rewrote the distribution's 20auto-upgrades and took the
// administrator's other values in it away
describe('the switch of the daily patches', () => {
	it('lives in a file of the panel that apt reads after the others', () => {
		expect(PERIODIC_CONF).toBe('/etc/apt/apt.conf.d/99zz-atc-server-periodic');
		const source = readFileSync(new URL('../os/unattended-upgrades.ts', import.meta.url), 'utf8');
		expect(source).not.toMatch(/write\(AUTO_UPGRADES/);
	});

	it('is read as apt reads it, and from the files when apt does not answer', () => {
		const dump =
			'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n';
		expect(patchesOn(dump, periodicConf(false), '')).toBe(true);
		expect(patchesOn('', periodicConf(false), periodicConf(true))).toBe(false);
		expect(patchesOn('', '', periodicConf(true))).toBe(true);
		expect(patchesOn('', '', '')).toBe(false);
	});
});

describe('parseProcSwaps and parseAutoUpgrades', () => {
	// a server of 8 GB without swap showed the 17 GB of the machine it lies on, beside "no swap"
	it('says what swap this server may use, not what the machine below has', () => {
		const listed = { totalBytes: 17_000, usedBytes: 130, file: null };
		expect(swapOfServer(listed, { swapTotalBytes: 0, swapFreeBytes: 0 })).toEqual({
			totalBytes: 0,
			usedBytes: 0,
			file: null
		});
		expect(swapOfServer(listed, { swapTotalBytes: 17_000, swapFreeBytes: 16_870 })).toBe(listed);
	});
	it('sums swap devices and finds the swap file', () => {
		const text =
			'Filename\t\t\t\tType\t\tSize\t\tUsed\t\tPriority\n/swap.img                               file\t\t4003836\t\t126208\t\t-2\n';
		expect(parseProcSwaps(text)).toEqual({
			totalBytes: 4003836 * 1024,
			usedBytes: 126208 * 1024,
			file: '/swap.img'
		});
		expect(parseProcSwaps('')).toEqual({ totalBytes: 0, usedBytes: 0, file: null });
		expect(parseAutoUpgrades('APT::Periodic::Unattended-Upgrade "1";')).toBe(true);
		expect(parseAutoUpgrades('APT::Periodic::Unattended-Upgrade "0";')).toBe(false);
	});
	// switching the patches off stopped the daily read of the lists too: "0 updates" for good
	it('keeps reading the package lists while patches are off', () => {
		expect(periodicConf(false)).toContain('Update-Package-Lists "1"');
		expect(parseAutoUpgrades(periodicConf(false))).toBe(false);
		expect(parseAutoUpgrades(periodicConf(true))).toBe(true);
		expect(
			listsOff('APT::Periodic::Update-Package-Lists "0";\nAPT::Periodic::Unattended-Upgrade "0";\n')
		).toBe(true);
		expect(listsOff(periodicConf(false))).toBe(false);
	});
	it('reads whether patches restart the server and when the next run is', () => {
		expect(parseAutoReboot('Unattended-Upgrade::Automatic-Reboot "true";')).toBe(true);
		expect(parseAutoReboot('Unattended-Upgrade::Automatic-Reboot "false";')).toBe(false);
		expect(parseAutoReboot('Unattended-Upgrade::Automatic-Reboot-Time "02:00";')).toBe(false);
		expect(parseTimerNext('{"type":"t","data":1797479632411749}')).toBe('2026-12-17T03:53:52.411Z');
		expect(parseTimerNext('{"type":"t","data":0}')).toBeNull();
		expect(parseTimerNext('{"type":"t","data":18446744073709551615}')).toBeNull();
		expect(parseTimerNext('')).toBeNull();
	});
});

describe('server identity', () => {
	const csv = [
		'version,codename,series,created,release,eol,eol-server,eol-esm,eol-legacy',
		'22.04 LTS,Jammy Jellyfish,jammy,2021-10-14,2022-04-21,2027-06-01,2027-06-01,2032-04-21,2037-04-30',
		'25.10,Questing Quokka,questing,2025-04-17,2025-10-09,2026-07-09'
	].join('\n');
	it('finds the support dates of the release', () => {
		expect(parseSupportDates(csv, 'jammy')).toEqual({
			supportEnd: '2027-06-01',
			extendedSupportEnd: '2032-04-21'
		});
		expect(parseSupportDates(csv, 'questing')).toEqual({
			supportEnd: '2026-07-09',
			extendedSupportEnd: null
		});
		for (const [text, series] of [
			[csv, 'bookworm'],
			[csv, ''],
			['', 'jammy']
		] as const)
			expect(parseSupportDates(text, series)).toEqual({
				supportEnd: null,
				extendedSupportEnd: null
			});
	});
	it('drops the template values of board makers', () => {
		expect(dmiValue('Parallels International GmbH.\n')).toBe('Parallels International GmbH.');
		for (const v of ['', 'To Be Filled By O.E.M.', 'Default string', 'System Product Name'])
			expect(dmiValue(v)).toBeNull();
	});
});
