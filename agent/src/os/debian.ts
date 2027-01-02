// Debian: the same tools as Ubuntu, but a minimal installation brings few of them (install.sh adds
// them on the first installation), and DNS is usually not systemd-resolved's.
import { exists, read } from './files.ts';
import { apt, DEBIAN_PACKAGE_NAMES, installDockerFromApt } from './apt.ts';
import { localeGenFromList } from './locale-gen.ts';
import { parseSupportDates } from './distro-info.ts';
import { suryPhp } from './sury.ts';
import { ufw } from './ufw.ts';
import { unattendedUpgrades } from './unattended-upgrades.ts';
import type { Platform } from './types.ts';

export const debian: Platform = {
	id: 'debian',
	versions: ['12', '13'],
	packages: apt,
	packageNames: DEBIAN_PACKAGE_NAMES,
	fail2banPackages: ['fail2ban', 'python3-systemd'],
	vpnPackages: ['wireguard-tools', 'dnsmasq-base'],
	wallPackages: ['nftables'],
	installDocker: (step, log) => installDockerFromApt('debian', step, log),
	php: suryPhp,
	firewall: ufw,
	autoUpdates: unattendedUpgrades,
	locales: localeGenFromList,
	ssh: { unit: 'ssh.service', socket: 'ssh.socket', runtimeDir: '/run/sshd' },
	adminGroup: 'sudo',
	// the cloud images use one or the other
	reservedUsers: ['debian', 'admin'],
	rebootRequired: () => exists('/run/reboot-required'),
	supportDates: async (release) => {
		const csv = await read('/usr/share/distro-info/debian.csv');
		// the LTS years are free and come from the same repository, so they count as support
		return {
			supportEnd: parseSupportDates(csv, release.VERSION_CODENAME ?? '').supportEnd,
			extendedSupportEnd: null,
			extendedSupportName: null
		};
	}
};
