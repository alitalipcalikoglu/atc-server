import type { DependencyId, DependencySource, DependencyState } from '#lib/deps.js';
import type { Tone } from '#lib/components/app/tone.js';
import * as m from '#lib/paraglide/messages.js';

export const dependencyLabels: Record<DependencyId, () => string> = {
	panel: m.deps_name_panel,
	agent: m.deps_name_agent,
	node: m.deps_name_node,
	pm2: m.deps_name_pm2,
	caddy: m.deps_name_caddy,
	docker: m.deps_name_docker,
	fail2ban: m.deps_name_fail2ban,
	ufw: m.deps_name_ufw,
	git: m.deps_name_git,
	restic: m.deps_name_restic
};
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
	restic: m.deps_role_restic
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
