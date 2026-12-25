import { PASSWORD_MIN } from '#lib/shared/password-policy.js';
import { matchesQuery } from '#lib/filter.js';
// Pure helpers for the Security page: finding metadata, input validation shared by the forms and
// the actions, the sudo/lockout guards and the dialog states.
import type { Tone } from '#lib/components/app/tone.js';
import type { Reach } from '#lib/shared/firewall.js';
import type { UndoDone, UndoWaiting } from '#lib/shared/undo.js';

export const SECURITY_TABS = ['overview', 'firewall', 'ssh', 'users', 'fail2ban'] as const;
export type SecurityTab = (typeof SECURITY_TABS)[number];

export type SecurityFindingCode =
	| 'panel_plain_http'
	| 'firewall_off'
	| 'firewall_missing'
	| 'docker_ports_open'
	| 'docker_unread'
	| 'vpn_ports_unguarded'
	| 'vpn_ports_unread'
	| 'ssh_password_on'
	| 'ssh_root_password'
	| 'ssh_change_waiting'
	| 'firewall_change_waiting'
	| 'fail2ban_missing'
	| 'fail2ban_inactive';
export type Severity = 'high' | 'medium' | 'low';

/** A page outside Security where a finding is fixed. */
export const FINDING_PAGES = { panel: '/sites?tab=panel' } as const;
export type FindingPage = keyof typeof FINDING_PAGES;

/** Severity and where a finding is fixed: a tab of the Security page, or another page. */
export const FINDING_META: Record<
	SecurityFindingCode,
	{ severity: Severity } & ({ tab: SecurityTab } | { page: FindingPage })
> = {
	panel_plain_http: { severity: 'high', page: 'panel' },
	firewall_off: { severity: 'high', tab: 'firewall' },
	firewall_missing: { severity: 'high', tab: 'firewall' },
	docker_ports_open: { severity: 'medium', tab: 'firewall' },
	docker_unread: { severity: 'medium', tab: 'firewall' },
	vpn_ports_unguarded: { severity: 'high', tab: 'firewall' },
	vpn_ports_unread: { severity: 'medium', tab: 'firewall' },
	ssh_password_on: { severity: 'medium', tab: 'ssh' },
	ssh_root_password: { severity: 'high', tab: 'ssh' },
	ssh_change_waiting: { severity: 'medium', tab: 'ssh' },
	firewall_change_waiting: { severity: 'medium', tab: 'firewall' },
	fail2ban_missing: { severity: 'medium', tab: 'fail2ban' },
	fail2ban_inactive: { severity: 'medium', tab: 'fail2ban' }
};
/** A change on trial as a page shows it: with the seconds left when the page was loaded. */
export type UndoView = UndoWaiting & { left: number };
export const undoView = (undo: UndoWaiting | undefined, now = Date.now()): UndoView | undefined =>
	undo && { ...undo, left: Math.max(0, Math.ceil((Date.parse(undo.deadline) - now) / 1000)) };

export const severityTone = (s: Severity): Tone => (s === 'high' ? 'err' : 'warn');

/** `80`, `80,443`, `6000:6100`: same rule as the agent's `firewall.rule.add`. */
export const PORT_SPEC = /^\d{1,5}(:\d{1,5})?(,\d{1,5}(:\d{1,5})?){0,14}$/;
export const FIREWALL_ACTIONS = ['allow', 'deny', 'limit'] as const;
export const FIREWALL_PROTOS = ['tcp', 'udp', 'any'] as const;
export const ROOT_LOGIN_MODES = ['yes', 'prohibit-password', 'no'] as const;
export const FINDTIME_SPEC = /^\d+[smhd]?$/;
export const BANTIME_SPEC = /^-?\d+[smhdw]?$/;
/** Shortest password of a panel account and of a Linux user. */
export const MIN_PASSWORD_LENGTH = PASSWORD_MIN;

/** Every number of a port spec is 1-65535 and every range ascends. */
export function validPortSpec(spec: string): boolean {
	if (!PORT_SPEC.test(spec)) return false;
	return spec.split(',').every((part) => {
		const [a, b] = part.split(':').map(Number);
		return a >= 1 && a <= 65535 && (b === undefined || (b >= a && b <= 65535));
	});
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
export function isIpv4(value: string): boolean {
	return IPV4.test(value);
}
export function isIpv6(value: string): boolean {
	if (!/^[0-9a-fA-F:.]+$/.test(value) || !value.includes(':')) return false;
	const halves = value.split('::');
	if (halves.length > 2) return false;
	const groups = (s: string) => (s === '' ? [] : s.split(':'));
	const all = halves.flatMap(groups);
	const last = all[all.length - 1];
	let count = all.length;
	if (last?.includes('.')) {
		if (!isIpv4(last)) return false;
		count += 1; // an embedded IPv4 tail takes two groups
		all.pop();
	}
	if (!all.every((g) => /^[0-9a-fA-F]{1,4}$/.test(g))) return false;
	return halves.length === 2 ? count < 8 : count === 8;
}
export const isIpAddress = (value: string): boolean => isIpv4(value) || isIpv6(value);
/** An address or a CIDR (`10.0.0.0/8`), as the firewall source field takes it. */
export function isAddressOrCidr(value: string): boolean {
	const [addr, bits, ...rest] = value.split('/');
	if (rest.length > 0 || !isIpAddress(addr)) return false;
	if (bits === undefined) return true;
	if (!/^\d{1,3}$/.test(bits)) return false;
	return Number(bits) <= (isIpv4(addr) ? 32 : 128);
}

export type UserRow = { name: string; sudo: boolean };

/** Sudo may be revoked from neither root nor the last remaining sudo user. */
export function canRevokeSudo(users: readonly UserRow[], name: string): boolean {
	if (name === 'root') return false;
	return users.some((u) => u.sudo && u.name !== name && u.name !== 'root');
}

export type KeyView = { type: string; fingerprint: string; bits: number; comment: string };
export type UserView = {
	name: string;
	uid: number;
	sudo: boolean;
	keys: number;
	keyList: readonly KeyView[];
	canRevoke: boolean;
	/** root (and the agent's reserved accounts) cannot be deleted from the panel. */
	canDelete: boolean;
};
export type RuleView = {
	num: number;
	to: string;
	action: string;
	from: string;
	v6: boolean;
	comment: string | null;
	coversSsh: boolean;
};
export type FirewallView = {
	/** Name of the firewall program ("ufw"). */
	tool: string;
	installed: boolean;
	active: boolean;
	/** Every port sshd listens on; empty when they could not be read. */
	sshPorts: readonly number[];
	/** Who reaches SSH from outside. */
	ssh: Reach;
	rules: readonly RuleView[];
	/** Containers the internet reaches past the firewall, each with its open ports. */
	dockerOpen: readonly { name: string; ports: readonly string[] }[];
	/** Docker is there and did not answer: which ports are open is not known. */
	dockerUnread: boolean;
	/** A change on trial, and the last one nobody kept (shared/undo.ts). */
	undo?: UndoView;
	undone?: UndoDone;
};
export type SshView = {
	port: number;
	ports: readonly number[];
	permitRootLogin: string;
	passwordAuthentication: boolean;
	sudoUsersWithKeys: readonly string[];
	rootHasKey: boolean;
	/** A change on trial, and the last one nobody kept (shared/undo.ts). */
	undo?: UndoView;
	undone?: UndoDone;
};
export type JailView = {
	name: string;
	currentlyFailed: number;
	totalFailed: number;
	currentlyBanned: number;
	totalBanned: number;
};
export type Ban = { jail: string; ip: string };
/** One page of the banned addresses; `next` is the offset of the following one. */
export type BansPage = { items: Ban[]; total: number; next: number | null };
/** Banned addresses per page: a server under attack can hold many thousands. */
export const BANS_PAGE = 100;

/** The banned addresses matching `q` (address or jail), from `offset` on. */
export function bansPage(
	jails: readonly { name: string; bannedIps: readonly string[] }[],
	q: string,
	offset: number
): BansPage {
	const all = jails
		.flatMap((j) => j.bannedIps.map((ip) => ({ jail: j.name, ip })))
		.filter((b) => matchesQuery(q, b.ip, b.jail));
	const items = all.slice(offset, offset + BANS_PAGE);
	const end = offset + items.length;
	return { items, total: all.length, next: end < all.length ? end : null };
}

export type Fail2banView = {
	installed: boolean;
	active: boolean;
	config: { maxretry: number; findtime: string; bantime: string; ignoreip: string[] } | null;
	jails: readonly JailView[];
	/** The first page; the next ones come from /api/security/bans as the list is scrolled. */
	bans: BansPage;
};

export type ActiveSecurity =
	| null
	| { kind: 'firewall'; enable: boolean }
	| { kind: 'addRule' }
	| { kind: 'deleteRule'; rule: RuleView }
	| {
			kind: 'ssh';
			fields: { port: string; permitRootLogin: string; passwordAuthentication: string };
			/** The change can shut somebody out: it goes back unless it is kept (shared/undo.ts). */
			trial: boolean;
	  }
	| { kind: 'password'; user: UserView }
	| { kind: 'addUser' }
	| { kind: 'deleteUser'; user: UserView }
	| { kind: 'sudo'; user: UserView; sudo: boolean }
	| { kind: 'addKey'; user: UserView }
	| { kind: 'removeKey'; user: UserView; key: KeyView }
	| { kind: 'f2bInstall' }
	| { kind: 'f2bActive'; enable: boolean }
	| {
			kind: 'f2bConfig';
			fields: { maxretry: string; findtime: string; bantime: string; ignoreip: string };
	  }
	| { kind: 'ban' }
	| { kind: 'unban'; jail: string; ip: string };

/** Name of a key file the panel makes: `id_ed25519_<host>_<user>`, safe as a file name anywhere. */
export function keyFileName(host: string, user: string): string {
	const safe = (s: string) =>
		s.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|-+$/g, '') || 'server';
	return `id_ed25519_${safe(host)}_${safe(user)}`;
}

/** The `ssh` line that connects as `user` (`-p PORT` when the port is not known); `keyFile` adds `-i` for a key outside the default names. */
export function sshConnectCommand(
	user: string,
	host: string,
	port: number | null,
	keyFile?: string
): string {
	const key = keyFile ? `-i ${keyFile} ` : '';
	return `ssh ${key}${port === 22 ? '' : `-p ${port ?? 'PORT'} `}${user}@${host}`;
}
