import {
	isSystemPackage,
	type DependencyId,
	type DependencySource,
	type DependencyState,
	type SystemPackageId
} from '#lib/deps.js';
import type { Tone } from '#lib/components/app/tone.js';
import * as m from '#lib/paraglide/messages.js';

const pieceLabels: Record<Exclude<DependencyId, SystemPackageId>, () => string> = {
	panel: m.deps_name_panel,
	agent: m.deps_name_agent,
	node: m.deps_name_node,
	pm2: m.deps_name_pm2,
	caddy: m.deps_name_caddy,
	docker: m.deps_name_docker,
	fail2ban: m.deps_name_fail2ban,
	ufw: m.deps_name_ufw,
	git: m.deps_name_git,
	restic: m.deps_name_restic,
	rclone: m.deps_name_rclone
};
/** A system package goes by its apt name. */
export const dependencyLabel = (id: DependencyId): string =>
	isSystemPackage(id) ? id : pieceLabels[id]();
/** What the dependency does, shown under its name. */
export const dependencyRoles: Record<DependencyId, () => string> = {
	panel: m.deps_role_panel,
	agent: m.deps_role_agent,
	node: m.deps_role_node,
	pm2: m.deps_role_pm2,
	caddy: m.deps_role_caddy,
	docker: m.deps_role_docker,
	fail2ban: m.deps_role_fail2ban,
	ufw: m.deps_role_ufw,
	git: m.deps_role_git,
	restic: m.deps_role_restic,
	rclone: m.deps_role_rclone,
	'cifs-utils': m.deps_role_cifs_utils,
	'nfs-common': m.deps_role_nfs_common,
	fuse3: m.deps_role_fuse3,
	'build-essential': m.deps_role_build_essential,
	python3: m.deps_role_python3,
	'openssh-client': m.deps_role_openssh_client,
	curl: m.deps_role_curl,
	'ca-certificates': m.deps_role_ca_certificates,
	gnupg: m.deps_role_gnupg,
	'apt-transport-https': m.deps_role_apt_transport_https,
	'debian-keyring': m.deps_role_debian_keyring,
	'debian-archive-keyring': m.deps_role_debian_archive_keyring,
	rsync: m.deps_role_rsync,
	'xz-utils': m.deps_role_xz_utils,
	unzip: m.deps_role_unzip,
	zip: m.deps_role_zip,
	libatomic1: m.deps_role_libatomic1
};
export const dependencyStateLabels: Record<DependencyState, () => string> = {
	running: m.deps_state_running,
	stopped: m.deps_state_stopped,
	installed: m.deps_state_installed,
	missing: m.deps_state_missing
};
export const dependencyStateTones: Record<DependencyState, Tone> = {
	running: 'ok',
	stopped: 'err',
	installed: 'ok',
	missing: 'muted'
};
export const dependencySourceLabels: Record<DependencySource, () => string> = {
	apt: m.deps_source_apt,
	release: m.deps_source_release,
	panel: m.deps_source_panel
};
