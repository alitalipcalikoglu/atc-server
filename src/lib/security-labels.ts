import type { FindingPage, SecurityFindingCode, SecurityTab, Severity } from '#lib/security.js';
import * as m from '#lib/paraglide/messages.js';

export const tabLabels: Record<SecurityTab, () => string> = {
	overview: m.security_tab_overview,
	firewall: m.security_tab_firewall,
	ssh: m.security_tab_ssh,
	users: m.security_tab_users,
	fail2ban: m.security_tab_fail2ban
};

/** The pages outside Security a finding leads to, as the navigation names them. */
export const findingPageLabels: Record<FindingPage, () => string> = {
	panel: m.security_finding_page_panel
};

export const findingTitles: Record<SecurityFindingCode, () => string> = {
	panel_plain_http: m.security_finding_plain_http,
	firewall_off: m.security_finding_firewall_off,
	firewall_missing: m.security_finding_firewall_missing,
	docker_ports_open: m.security_finding_docker_ports,
	docker_unread: m.security_finding_docker_unread,
	vpn_ports_unguarded: m.security_finding_vpn_unguarded,
	vpn_ports_unread: m.security_finding_vpn_unread,
	ssh_password_on: m.security_finding_ssh_password_on,
	ssh_root_password: m.security_finding_ssh_root_password,
	ssh_change_waiting: m.security_finding_ssh_waiting,
	firewall_change_waiting: m.security_finding_firewall_waiting,
	fail2ban_missing: m.security_finding_fail2ban_missing,
	fail2ban_inactive: m.security_finding_fail2ban_inactive
};
export const findingDescriptions: Record<SecurityFindingCode, () => string> = {
	panel_plain_http: m.security_finding_plain_http_desc,
	firewall_off: m.security_finding_firewall_off_desc,
	firewall_missing: m.security_finding_firewall_missing_desc,
	docker_ports_open: m.security_finding_docker_ports_desc,
	docker_unread: m.security_finding_docker_unread_desc,
	vpn_ports_unguarded: m.security_finding_vpn_unguarded_desc,
	vpn_ports_unread: m.security_finding_vpn_unread_desc,
	ssh_password_on: m.security_finding_ssh_password_on_desc,
	ssh_root_password: m.security_finding_ssh_root_password_desc,
	ssh_change_waiting: m.security_finding_change_waiting_desc,
	firewall_change_waiting: m.security_finding_change_waiting_desc,
	fail2ban_missing: m.security_finding_fail2ban_missing_desc,
	fail2ban_inactive: m.security_finding_fail2ban_inactive_desc
};
export const severityLabels: Record<Severity, () => string> = {
	high: m.security_severity_high,
	medium: m.security_severity_medium,
	low: m.security_severity_low
};

export const actionLabels: Record<string, () => string> = {
	ALLOW: m.security_action_allow,
	DENY: m.security_action_deny,
	REJECT: m.security_action_reject,
	LIMIT: m.security_action_limit
};
/** A rule action from ufw, translated; unknown wording is shown as it came. */
export const actionLabel = (action: string): string => {
	const key = action.split(' ')[0]?.toUpperCase() ?? action;
	return actionLabels[key]?.() ?? action;
};
export const actionTone = (action: string): 'ok' | 'err' | 'warn' | 'muted' => {
	const key = action.split(' ')[0]?.toUpperCase();
	return key === 'ALLOW'
		? 'ok'
		: key === 'DENY' || key === 'REJECT'
			? 'err'
			: key === 'LIMIT'
				? 'warn'
				: 'muted';
};
export const actionOptions = () => [
	{ value: 'allow', label: m.security_action_allow() },
	{ value: 'deny', label: m.security_action_deny() },
	{ value: 'limit', label: m.security_action_limit() }
];
export const protoOptions = () => [
	{ value: 'tcp', label: 'TCP' },
	{ value: 'udp', label: 'UDP' },
	{ value: 'any', label: m.security_proto_any() }
];
export const rootLoginOptions = () => [
	{ value: 'yes', label: m.security_root_yes() },
	{ value: 'prohibit-password', label: m.security_root_keys_only() },
	{ value: 'no', label: m.security_root_no() }
];
export const rootLoginLabel = (mode: string): string =>
	rootLoginOptions().find((o) => o.value === mode)?.label ?? mode;

/**
 * A place of a firewall rule in the reader's words: ufw writes `Anywhere` for every address and
 * `53 on wg0` for one network interface; ports and addresses stay as they are.
 */
export function placeLabel(place: string): string {
	const [, what = place, iface] = /^(.*?)(?: on (\S+))?$/.exec(place) ?? [];
	const said = what === 'Anywhere' ? m.security_place_any() : what;
	return iface ? m.security_place_on({ place: said, iface }) : said;
}
