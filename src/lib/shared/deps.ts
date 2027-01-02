// Dependencies of the panel itself (Settings › Dependencies): ids, how each one is updated and the
// state the row shows. Pure, so the server view and the components share it.
export const DEPENDENCY_IDS = [
	'panel',
	'agent',
	'node',
	'pm2',
	'caddy',
	'docker',
	'fail2ban',
	'firewall',
	'git',
	'restic',
	'rclone',
	'caddy-filter'
] as const;
/** System packages `install.sh` adds for the pieces above; each id is its package name on Debian and Ubuntu;
 * what another system calls it is in its profile (agent/src/os). */
export const SYSTEM_PACKAGE_IDS = [
	'build-essential',
	'python3',
	'openssh-client',
	'curl',
	'ca-certificates',
	'gnupg',
	'gpgv',
	'apt-transport-https',
	'debian-keyring',
	'debian-archive-keyring',
	'rsync',
	'xz-utils',
	'unzip',
	'libatomic1'
] as const;
/**
 * Added by the panel when a feature needs them (remote disks, Git LFS, the VPN, disk quotas, fail2ban's
 * journal reader); listed only where they are installed. Every package the agent installs is
 * here or above (agent/src/os/packages.test.ts).
 */
export const ON_DEMAND_PACKAGE_IDS = [
	'cifs-utils',
	'nfs-common',
	'fuse3',
	'wireguard-tools',
	'dnsmasq-base',
	'nftables',
	'quota',
	'python3-systemd',
	'git-lfs',
	'php',
	'nginx'
] as const;
export type OnDemandPackageId = (typeof ON_DEMAND_PACKAGE_IDS)[number];
export type SystemPackageId = (typeof SYSTEM_PACKAGE_IDS)[number] | OnDemandPackageId;
/** Dependencies that come from the system's package manager. */
export const PACKAGED_IDS = [
	'caddy',
	'docker',
	'fail2ban',
	'firewall',
	'git',
	...SYSTEM_PACKAGE_IDS,
	...ON_DEMAND_PACKAGE_IDS
] as const;
export type PackagedId = (typeof PACKAGED_IDS)[number];
export type DependencyId = (typeof DEPENDENCY_IDS)[number] | SystemPackageId;
export const isSystemPackage = (id: string): id is SystemPackageId =>
	[...SYSTEM_PACKAGE_IDS, ...ON_DEMAND_PACKAGE_IDS].some((p) => p === id);
export const isDependency = (id: string): id is DependencyId =>
	DEPENDENCY_IDS.some((d) => d === id) || isSystemPackage(id);
/** package: from the system's package manager; release: a binary pinned to a release; panel: ships with the panel build. */
export type DependencySource = 'package' | 'release' | 'panel';
export type DependencyState = 'running' | 'stopped' | 'resting' | 'installed' | 'missing';

export type DependencyView = {
	id: DependencyId;
	source: DependencySource;
	package: string | null;
	installed: boolean;
	version: string | null;
	/** Newest version known locally (package candidate, pinned release, cached panel check). */
	candidate: string | null;
	unit: string | null;
	active: boolean | null;
	state: DependencyState;
	/** A newer version is known and this row can start the upgrade itself. */
	updatable: boolean;
};

export function dependencyState(d: {
	installed: boolean;
	unit: string | null;
	active: boolean | null;
	resting?: boolean;
}): DependencyState {
	if (!d.installed) return 'missing';
	// stopped on purpose until it is needed: shown as stopped it read as a fault
	if (d.unit && d.active === false && d.resting) return 'resting';
	if (d.unit && d.active !== null) return d.active ? 'running' : 'stopped';
	return 'installed';
}

/** Whether `candidate` names a different version than `version` (package versions compare as strings:
 * the candidate equals the installed string exactly when nothing newer is known). */
export function hasNewer(version: string | null, candidate: string | null): boolean {
	if (!version || !candidate) return false;
	return normalize(version) !== normalize(candidate);
}
const normalize = (v: string) => v.trim().replace(/^v/, '');
