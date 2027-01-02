import {
	isSystemPackage,
	type DependencyId,
	type DependencySource,
	type DependencyState,
	type SystemPackageId
} from '#lib/shared/deps.js';
import type { Tone } from '#lib/components/app/tone.js';
import * as m from '#lib/paraglide/messages.js';

const pieceLabels: Record<Exclude<DependencyId, SystemPackageId>, (app: string) => string> = {
	panel: (name) => m.deps_name_panel({ name }),
	agent: (name) => m.deps_name_agent({ name }),
	node: m.deps_name_node,
	pm2: m.deps_name_pm2,
	caddy: m.deps_name_caddy,
	docker: m.deps_name_docker,
	fail2ban: m.deps_name_fail2ban,
	firewall: m.deps_name_firewall,
	git: m.deps_name_git,
	restic: m.deps_name_restic,
	rclone: m.deps_name_rclone,
	'caddy-filter': m.deps_name_caddy_filter
};
/** A system package goes by the name this system gives it; the panel's own parts by the app name. */
export const dependencyLabel = (
	d: { id: DependencyId; package: string | null },
	app: string
): string => (isSystemPackage(d.id) ? (d.package ?? d.id) : pieceLabels[d.id](app));
/** What the dependency does, shown under its name. */
export const dependencyRoles: Record<DependencyId, () => string> = {
	panel: m.deps_role_panel,
	agent: m.deps_role_agent,
	node: m.deps_role_node,
	pm2: m.deps_role_pm2,
	caddy: m.deps_role_caddy,
	docker: m.deps_role_docker,
	fail2ban: m.deps_role_fail2ban,
	firewall: m.deps_role_firewall,
	git: m.deps_role_git,
	restic: m.deps_role_restic,
	rclone: m.deps_role_rclone,
	'caddy-filter': m.deps_role_caddy_filter,
	'cifs-utils': m.deps_role_cifs_utils,
	'nfs-common': m.deps_role_nfs_common,
	fuse3: m.deps_role_fuse3,
	'wireguard-tools': m.deps_role_wireguard_tools,
	'dnsmasq-base': m.deps_role_dnsmasq_base,
	nftables: m.deps_role_nftables,
	quota: m.deps_role_quota,
	'git-lfs': m.deps_role_git_lfs,
	'python3-systemd': m.deps_role_python3_systemd,
	php: m.deps_role_php,
	nginx: m.deps_role_nginx,
	'build-essential': m.deps_role_build_essential,
	python3: m.deps_role_python3,
	'openssh-client': m.deps_role_openssh_client,
	curl: m.deps_role_curl,
	'ca-certificates': m.deps_role_ca_certificates,
	gnupg: m.deps_role_gnupg,
	gpgv: m.deps_role_gpgv,
	'apt-transport-https': m.deps_role_apt_transport_https,
	'debian-keyring': m.deps_role_debian_keyring,
	'debian-archive-keyring': m.deps_role_debian_archive_keyring,
	rsync: m.deps_role_rsync,
	'xz-utils': m.deps_role_xz_utils,
	unzip: m.deps_role_unzip,
	libatomic1: m.deps_role_libatomic1
};
export const dependencyStateLabels: Record<DependencyState, () => string> = {
	running: m.deps_state_running,
	stopped: m.deps_state_stopped,
	resting: m.deps_state_resting,
	installed: m.deps_state_installed,
	missing: m.deps_state_missing
};
export const dependencyStateTones: Record<DependencyState, Tone> = {
	running: 'ok',
	stopped: 'err',
	resting: 'muted',
	installed: 'ok',
	missing: 'muted'
};
export const dependencySourceLabels: Record<DependencySource, () => string> = {
	package: m.deps_source_package,
	release: m.deps_source_release,
	panel: m.deps_source_panel
};
