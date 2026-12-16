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
	'ufw',
	'git',
	'restic'
] as const;
/** System packages `install.sh` adds for the pieces above; each id is its apt package name. */
export const SYSTEM_PACKAGE_IDS = [
	'build-essential',
	'python3',
	'openssh-client',
	'curl',
	'ca-certificates',
	'gnupg',
	'apt-transport-https',
	'debian-keyring',
	'debian-archive-keyring',
	'rsync',
	'xz-utils',
	'unzip',
	'zip',
	'libatomic1'
] as const;
export type SystemPackageId = (typeof SYSTEM_PACKAGE_IDS)[number];
export type DependencyId = (typeof DEPENDENCY_IDS)[number] | SystemPackageId;
export const isSystemPackage = (id: string): id is SystemPackageId =>
	(SYSTEM_PACKAGE_IDS as readonly string[]).includes(id);
/** apt: a Debian package; release: a binary pinned to a release; panel: ships with the panel build. */
export type DependencySource = 'apt' | 'release' | 'panel';
export type DependencyState = 'running' | 'stopped' | 'installed' | 'missing';

export type DependencyView = {
	id: DependencyId;
	source: DependencySource;
	package: string | null;
	installed: boolean;
	version: string | null;
	/** Newest version known locally (apt candidate, pinned release, cached panel check). */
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
}): DependencyState {
	if (!d.installed) return 'missing';
	if (d.unit && d.active !== null) return d.active ? 'running' : 'stopped';
	return 'installed';
}

/** Whether `candidate` names a different version than `version` (apt versions compare as strings:
 * the candidate equals the installed string exactly when nothing newer is known). */
export function hasNewer(version: string | null, candidate: string | null): boolean {
	if (!version || !candidate) return false;
	return normalize(version) !== normalize(candidate);
}
const normalize = (v: string) => v.trim().replace(/^v/, '');
