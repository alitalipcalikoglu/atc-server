// Ubuntu: apt, unattended-upgrades, ufw and locale-gen.
import { exists, read } from './files.ts';
import { apt, DEBIAN_PACKAGE_NAMES, installDockerFromApt } from './apt.ts';
import { localeGen } from './locale-gen.ts';
import { parseSupportDates } from './distro-info.ts';
import { suryPhp } from './sury.ts';
import { ufw } from './ufw.ts';
import { unattendedUpgrades } from './unattended-upgrades.ts';
import type { Platform } from './types.ts';

export const ubuntu: Platform = {
	id: 'ubuntu',
	versions: ['22.04', '24.04', '26.04'],
	packages: apt,
	packageNames: DEBIAN_PACKAGE_NAMES,
	fail2banPackages: ['fail2ban', 'python3-systemd'],
	vpnPackages: ['wireguard-tools', 'dnsmasq-base'],
	wallPackages: ['nftables'],
	installDocker: (step, log) => installDockerFromApt('ubuntu', step, log),
	php: suryPhp,
	firewall: ufw,
	autoUpdates: unattendedUpgrades,
	locales: localeGen,
	// 22.10 and later start sshd through the socket
	ssh: { unit: 'ssh.service', socket: 'ssh.socket', runtimeDir: '/run/sshd' },
	adminGroup: 'sudo',
	reservedUsers: ['ubuntu'],
	rebootRequired: () => exists('/run/reboot-required'),
	supportDates: async (release) => ({
		...parseSupportDates(
			await read('/usr/share/distro-info/ubuntu.csv'),
			release.VERSION_CODENAME ?? ''
		),
		extendedSupportName: 'Ubuntu Pro'
	})
};
