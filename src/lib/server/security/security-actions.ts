// Form-action bodies of /security: parse, check the lockout guards, run through the security
// adapter, audit. Every mutation needs sudo mode.
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import {
	guarded,
	invalid,
	preRead,
	readingFirst,
	startAudited,
	type Outcome
} from '#lib/server/platform/action-kit.js';
import { bool, parseForm } from '#lib/server/platform/forms.js';
import { generateEd25519 } from '#lib/server/git/ssh-keygen.js';
import { keyFileName } from '#lib/security.js';
import { actionLabel } from '#lib/security-labels.js';
import {
	ackUndone,
	addFirewallRule,
	addKey,
	banIp,
	createShellUser,
	deleteFirewallRule,
	deleteShellUser,
	fail2banStatus,
	firewallStatus,
	installFail2ban,
	keepChange,
	listKeys,
	listShellUsers,
	removeKey,
	setFail2banConfig,
	setFail2banActive,
	setFirewall,
	setSshConfig,
	setUserPassword,
	setUserSudo,
	sshConfig,
	undoChange
} from '#lib/server/security/security.js';
import {
	BANTIME_SPEC,
	canRevokeSudo,
	FINDTIME_SPEC,
	FIREWALL_ACTIONS,
	FIREWALL_PROTOS,
	isAddressOrCidr,
	isIpAddress,
	MIN_PASSWORD_LENGTH,
	ROOT_LOGIN_MODES,
	validPortSpec
} from '#lib/security.js';
import { applyVpnSaid, vpnOnlyPorts, vpnWarning } from '#lib/server/vpn/apply.js';
import { getVpn, listRules } from '#lib/server/vpn/store.js';
import { accountPassword, unixName } from '#lib/shared/agent/ops/schemas.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { locksOut, type SshChange } from '#lib/shared/ssh-access.js';
import { UNDO_AREAS } from '#lib/shared/undo.js';
import * as m from '#lib/paraglide/messages.js';

const AREA = 'security';

/** The password of a Linux account as the agent takes it, with the form's own words. */
const linuxPassword = () =>
	accountPassword(MIN_PASSWORD_LENGTH, {
		short: m.security_error_password_short({ min: MIN_PASSWORD_LENGTH }),
		text: m.security_error_password_text()
	});
/** An invalid form reports its first field message when the dialog has no field to show it on. */
const badForm = (kind: string, fieldErrors: Record<string, string>): Outcome =>
	invalid(kind, Object.values(fieldErrors)[0] ?? m.security_error_invalid(), fieldErrors);
const optional = (max: number) =>
	z
		.string()
		.trim()
		.max(max)
		.transform((v) => (v === '' ? undefined : v))
		.optional();

/** The agent's own lockout guard: no key that could still sign in. Said at the field it is about. */
class SshKeyMissing extends Error {
	constructor(
		readonly field: 'passwordAuthentication' | 'permitRootLogin',
		cause: unknown
	) {
		super(
			field === 'permitRootLogin' ? m.security_error_root_no_key() : m.security_error_no_key(),
			{ cause }
		);
	}
}

/** What the agent's own guards refuse, in the panel's words; every other error as it came. */
async function refusalSaid<T>(work: Promise<T>): Promise<T> {
	try {
		return await work;
	} catch (err) {
		const d = (err instanceof AgentError && typeof err.detail === 'object' ? err.detail : null) as {
			reason?: string;
			by?: string;
			command?: string;
			unit?: string;
			port?: number;
		} | null;
		if (d?.reason === 'ssh_lockout')
			throw new Error(m.security_error_ssh_lockout(), { cause: err });
		if (d?.reason === 'sshd_ignores')
			throw new Error(m.security_error_sshd_ignores({ by: d.by ?? '' }), { cause: err });
		if (d?.reason === 'ssh_denied')
			throw new Error(m.security_error_ssh_denied({ command: d.command ?? '' }), { cause: err });
		if (d?.reason === 'ssh_down')
			throw new Error(m.security_error_ssh_down({ unit: d.unit ?? '' }), { cause: err });
		if (d?.reason === 'ssh_unread')
			throw new Error(m.security_error_ssh_unread({ command: d.command ?? 'sshd -T' }), {
				cause: err
			});
		if (d?.reason === 'ssh_port_shut')
			throw new Error(m.security_error_ssh_port_shut({ port: d.port ?? 0 }), { cause: err });
		if (d?.reason === 'no_keys') throw new SshKeyMissing('passwordAuthentication', err);
		if (d?.reason === 'no_root_key') throw new SshKeyMissing('permitRootLogin', err);
		if (d?.reason === 'undoing') throw new Error(m.security_error_undoing(), { cause: err });
		if (d?.reason === 'still_admin')
			throw new Error(
				d.by === 'sudoers'
					? m.security_error_still_admin_rule()
					: m.security_error_still_admin_group({ groups: d.by ?? '' }),
				{ cause: err }
			);
		throw err;
	}
}

/** Whether nobody could sign in over SSH after a change; unreadable settings leave it to the agent. */
async function shutsSsh(change: SshChange): Promise<boolean> {
	const ssh = await preRead('ssh.config', sshConfig());
	return ssh !== null && locksOut(ssh, change);
}

export const firewallAction = readingFirst(
	'firewall',
	async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(event.request, z.object({ active: bool }).strict());
		if (!parsed.data) return invalid('firewall', m.security_error_invalid());
		const { active } = parsed.data;
		const status = await preRead('firewall.status', firewallStatus());
		if (!status?.installed) return invalid('firewall', m.security_error_firewall_missing());
		return guarded(
			event,
			AREA,
			active ? 'firewall.enable' : 'firewall.disable',
			status.tool,
			async () => {
				const ports = active ? [] : await vpnOnlyPorts();
				if (ports.length > 0)
					throw new Error(m.security_error_firewall_vpn_ports({ ports: ports.join(', ') }));
				await refusalSaid(setFirewall(active));
				// a VPN changed while the firewall was off: its port and guards as they are now
				const vpn = active && getVpn() ? vpnWarning(await applyVpnSaid()) : {};
				return { active, sshPorts: status.sshPorts, ...vpn };
			}
		).then((o) => ({ ...o, kind: 'firewall' }));
	}
);

const areaForm = z.object({ area: z.enum(UNDO_AREAS) }).strict();

/** Keeps a change that is on trial (shared/undo.ts): the earlier settings do not come back. */
export const keepChangeAction = readingFirst(
	'keepChange',
	async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(event.request, areaForm);
		if (!parsed.data) return invalid('keepChange', m.security_error_invalid());
		const { area } = parsed.data;
		return guarded(event, AREA, 'undo.keep', area, async () => ({
			area,
			kept: (await keepChange(area)).kept
		})).then((o) => ({ ...o, kind: 'keepChange' }));
	}
);

/** Puts the settings from before a change on trial back now, without waiting for its time. */
export const undoChangeAction = readingFirst(
	'undoChange',
	async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(event.request, areaForm);
		if (!parsed.data) return invalid('undoChange', m.security_error_invalid());
		const { area } = parsed.data;
		return guarded(event, AREA, 'undo.now', area, async () => {
			const { undone } = await refusalSaid(undoChange(area));
			if (undone) {
				// asked for here: nobody needs to be told that it happened
				await ackUndone(area).catch(() => undefined);
				// what the VPN closes follows the port SSH is on again and the rules that came back
				if (getVpn()) return { area, undone, ...vpnWarning(await applyVpnSaid()) };
			}
			return { area, undone };
		}).then((o) => ({ ...o, kind: 'undoChange' }));
	}
);

export const addRuleAction = readingFirst(
	'addRule',
	async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(
			event.request,
			z
				.object({
					action: z.enum(FIREWALL_ACTIONS),
					port: z.string().trim().refine(validPortSpec, m.security_error_port()),
					proto: z.enum(FIREWALL_PROTOS),
					from: optional(64).refine(
						(v) => v === undefined || isAddressOrCidr(v),
						m.security_error_from()
					),
					comment: optional(60)
				})
				.strict()
		);
		if (!parsed.data)
			return {
				...invalid('addRule', m.security_error_invalid(), parsed.fieldErrors),
				values: parsed.values
			} as Outcome;
		const rule = parsed.data;
		const target = `${rule.action} ${rule.port}/${rule.proto}`;
		return guarded(
			event,
			AREA,
			'firewall.rule.add',
			target,
			async () => {
				const { inFront } = await addFirewallRule(rule);
				if (!inFront) return { target };
				const before = `${actionLabel(inFront.action)}: ${inFront.to}`;
				return {
					target,
					warning: m.security_rule_in_front({ port: rule.port, rule: before })
				};
			},
			{ from: rule.from ?? null }
		);
	}
);

export const deleteRuleAction = readingFirst(
	'deleteRule',
	async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(
			event.request,
			// the rule as the page showed it: its number may have moved since (the VPN renumbers rules)
			z
				.object({
					action: z.string().min(1).max(40),
					to: z.string().min(1).max(200),
					from: z.string().min(1).max(200)
				})
				.strict()
		);
		if (!parsed.data) return invalid('deleteRule', m.security_error_invalid());
		const rule = parsed.data;
		return guarded(
			event,
			AREA,
			'firewall.rule.delete',
			`${rule.action} ${rule.to}`,
			async () => {
				if (!(await deleteFirewallRule(rule))) throw new Error(m.security_error_rule_gone());
				return { target: rule.to };
			},
			{ from: rule.from }
		);
	}
);

export const sshAction = readingFirst('ssh', async (event: RequestEvent): Promise<Outcome> => {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z
			.object({
				port: z.coerce.number().int().min(1).max(65535),
				permitRootLogin: z.enum(ROOT_LOGIN_MODES),
				passwordAuthentication: bool
			})
			.strict()
	);
	if (!parsed.data)
		return badForm('ssh', parsed.fieldErrors?.port ? { port: m.security_error_ssh_port() } : {});
	const next = parsed.data;
	const current = await preRead('ssh.config', sshConfig());
	if (!current) return invalid('ssh', m.security_error_load());
	const patch = {
		...(next.port !== current.port && { port: next.port }),
		...(next.permitRootLogin !== current.permitRootLogin && {
			permitRootLogin: next.permitRootLogin
		}),
		...(next.passwordAuthentication !== current.passwordAuthentication && {
			passwordAuthentication: next.passwordAuthentication
		})
	};
	if (Object.keys(patch).length === 0) return invalid('ssh', m.security_error_no_change());
	// "key only" for root without a key of root's: root could not get in at all; said, not saved
	if (patch.permitRootLogin === 'prohibit-password' && !current.rootHasKey)
		return invalid('ssh', m.security_error_root_no_key(), {
			permitRootLogin: m.security_error_root_no_key()
		});
	if (patch.passwordAuthentication === false && current.sudoUsersWithKeys.length === 0)
		return invalid('ssh', m.security_error_no_key(), {
			passwordAuthentication: m.security_error_no_key()
		});
	if (locksOut(current, patch)) return invalid('ssh', m.security_error_ssh_lockout());
	return guarded(
		event,
		AREA,
		'ssh.config',
		'sshd',
		async () => {
			const set = await refusalSaid(setSshConfig(patch));
			// SSH only from the VPN: the guard follows the port, or the new one is open to everyone
			const vpn =
				patch.port !== undefined && listRules().some((r) => r.kind === 'ssh')
					? vpnWarning(await applyVpnSaid())
					: {};
			const [unsynced] = set.warnings ?? [];
			const said = [
				...(unsynced ? [m.security_ssh_saved_f2b({ reason: unsynced })] : []),
				...(vpn.warning ? [vpn.warning] : [])
			];
			return { port: next.port, ...(said.length ? { warning: said.join(' ') } : {}) };
		},
		patch,
		(err) =>
			err instanceof SshKeyMissing
				? { error: err.message, fieldErrors: { [err.field]: err.message } }
				: null
	);
});

async function knownUser(name: string) {
	return (await preRead('users', listShellUsers())).find((u) => u.name === name);
}

export const passwordAction = readingFirst(
	'password',
	async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(
			event.request,
			z
				.object({
					name: unixName,
					password: linuxPassword(),
					confirm: z.string()
				})
				.strict()
				.refine((v) => v.password === v.confirm, {
					path: ['confirm'],
					message: m.account_password_mismatch()
				})
		);
		if (!parsed.data) return invalid('password', m.security_error_invalid(), parsed.fieldErrors);
		const { name, password } = parsed.data;
		if (!(await knownUser(name))) return invalid('password', m.security_error_user_gone());
		return guarded(event, AREA, 'user.password', name, async () => {
			await setUserPassword(name, password);
			return { name };
		});
	}
);

export const sudoAction = readingFirst('sudo', async (event: RequestEvent): Promise<Outcome> => {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ name: unixName, sudo: bool }).strict());
	if (!parsed.data) return invalid('sudo', m.security_error_invalid());
	const { name, sudo } = parsed.data;
	const users = await preRead('users', listShellUsers());
	const user = users.find((u) => u.name === name);
	if (!user) return invalid('sudo', m.security_error_user_gone());
	if (!sudo) {
		if (!canRevokeSudo(users, name)) return invalid('sudo', m.security_error_last_sudo({ name }));
		if (await shutsSsh({ removeAdmin: name }))
			return invalid('sudo', m.security_error_lockout({ name }));
	}
	return guarded(event, AREA, sudo ? 'user.sudo.grant' : 'user.sudo.revoke', name, async () => {
		await refusalSaid(setUserSudo(name, sudo));
		return { name, sudo };
	});
});

export const addKeyAction = readingFirst(
	'addKey',
	async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(
			event.request,
			z
				.object({
					user: unixName,
					key: z.string().trim().min(20, m.security_error_key()).max(16_384, m.security_error_key())
				})
				.strict()
		);
		if (!parsed.data) return invalid('addKey', m.security_error_invalid(), parsed.fieldErrors);
		const { user, key } = parsed.data;
		if (!(await knownUser(user))) return invalid('addKey', m.security_error_user_gone());
		return guarded(
			event,
			AREA,
			'ssh.key.add',
			user,
			async () => {
				const added = await addKey(user, key);
				return { user, fingerprint: added.fingerprint };
			},
			undefined,
			// a rejected key is a problem of the field; a full disk or an agent that is down is not
			(err) => {
				if (!(err instanceof AgentError)) return null;
				if (err.code === 'bad_request')
					return {
						error: m.security_error_invalid(),
						fieldErrors: { key: m.security_error_key() }
					};
				if (err.code === 'conflict')
					return {
						error: m.security_error_invalid(),
						fieldErrors: { key: m.security_error_key_there() }
					};
				return null;
			}
		);
	}
);

/**
 * Makes a key pair here, adds its public half for the user and hands the private half back once:
 * it is in this response only, never stored, logged or audited (the audit records the fingerprint).
 */
export const generateKeyAction = readingFirst(
	'generateKey',
	async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(event.request, z.object({ user: unixName }).strict());
		if (!parsed.data) return invalid('generateKey', m.security_error_invalid());
		const { user } = parsed.data;
		if (!(await knownUser(user))) return invalid('generateKey', m.security_error_user_gone());
		const host = event.url.hostname;
		const made = generateEd25519(`${user}@${host}`);
		return guarded(event, AREA, 'ssh.key.generate', user, async () => {
			const added = await addKey(user, made.publicKey);
			return {
				user,
				fingerprint: added.fingerprint,
				privateKey: made.privateKey,
				fileName: keyFileName(host, user)
			};
		});
	}
);

export const removeKeyAction = readingFirst(
	'removeKey',
	async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(
			event.request,
			z.object({ user: unixName, fingerprint: z.string().min(10).max(200) }).strict()
		);
		if (!parsed.data) return invalid('removeKey', m.security_error_invalid());
		const { user, fingerprint } = parsed.data;
		const keys = await preRead('ssh.keys', listKeys(user));
		if (!keys.some((k) => k.fingerprint === fingerprint))
			return invalid('removeKey', m.security_error_key_gone());
		if (keys.length === 1 && (await shutsSsh({ loseKey: user })))
			return invalid('removeKey', m.security_error_lockout({ name: user }));
		return guarded(
			event,
			AREA,
			'ssh.key.remove',
			user,
			async () => {
				await refusalSaid(removeKey(user, fingerprint));
				return { user, fingerprint };
			},
			{ fingerprint }
		);
	}
);

export function installFail2banAction(event: RequestEvent): Outcome {
	requireSudo(event);
	return startAudited(
		event,
		AREA,
		'fail2ban.install',
		'fail2ban',
		installFail2ban,
		m.security_error_install_running()
	);
}

export const fail2banActiveAction = readingFirst(
	'f2bActive',
	async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(event.request, z.object({ active: bool }).strict());
		if (!parsed.data) return invalid('f2bActive', m.security_error_invalid());
		const { active } = parsed.data;
		const status = await preRead('fail2ban.status', fail2banStatus());
		if (!status?.installed) return invalid('f2bActive', m.security_error_f2b_missing());
		return guarded(
			event,
			AREA,
			active ? 'fail2ban.enable' : 'fail2ban.disable',
			'fail2ban',
			async () => {
				await setFail2banActive(active);
				return { active };
			}
		).then((o) => ({ ...o, kind: 'f2bActive' }));
	}
);

export const fail2banConfigAction = readingFirst(
	'f2bConfig',
	async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(
			event.request,
			z
				.object({
					maxretry: z.coerce
						.number()
						.int()
						.min(1, m.security_error_maxretry())
						.max(20, m.security_error_maxretry()),
					findtime: z.string().trim().regex(FINDTIME_SPEC, m.security_error_duration()),
					bantime: z.string().trim().regex(BANTIME_SPEC, m.security_error_duration()),
					ignoreip: z
						.string()
						.max(4000)
						.default('')
						.transform((s) => [...new Set(s.split(/[\s,]+/).filter(Boolean))])
						.superRefine((list, ctx) => {
							const bad = list.find((ip) => !isAddressOrCidr(ip));
							if (bad)
								ctx.addIssue({
									code: 'custom',
									message: m.security_error_ignoreip({ value: bad })
								});
							else if (list.length > 50)
								ctx.addIssue({ code: 'custom', message: m.security_error_ignoreip_many() });
						})
				})
				.strict()
		);
		if (!parsed.data) return badForm('f2bConfig', parsed.fieldErrors);
		const config = parsed.data;
		const status = await preRead('fail2ban.status', fail2banStatus());
		if (!status?.installed) return invalid('f2bConfig', m.security_error_f2b_missing());
		return guarded(
			event,
			AREA,
			'fail2ban.config',
			'fail2ban',
			async () => {
				const { notUnbanned = [] } = await setFail2banConfig(config);
				return notUnbanned.length
					? { warning: m.security_f2b_config_saved_banned({ ips: notUnbanned.join(', ') }) }
					: {};
			},
			config
		);
	}
);

export const banAction = readingFirst('ban', async (event: RequestEvent): Promise<Outcome> => {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z
			.object({
				jail: z.string().regex(/^[a-z0-9_-]{1,40}$/),
				ip: z.string().trim().refine(isIpAddress, m.security_error_ip()),
				unban: bool
			})
			.strict()
	);
	if (!parsed.data) return invalid('ban', m.security_error_invalid(), parsed.fieldErrors);
	const { jail, ip, unban } = parsed.data;
	const status = await preRead('fail2ban.status', fail2banStatus());
	if (!status?.jails.some((j) => j.name === jail)) return invalid('ban', m.security_error_jail());
	return guarded(
		event,
		AREA,
		unban ? 'fail2ban.unban' : 'fail2ban.ban',
		ip,
		async () => {
			await banIp(jail, ip, unban);
			return { ip, jail, unban };
		},
		{ jail }
	);
});

/** Built for each request: its messages are in the language of the request. */
const userForm = () =>
	z
		.object({
			name: unixName,
			password: linuxPassword(),
			confirm: z.string(),
			sudo: z.enum(['true', 'false']).default('false')
		})
		.strict()
		.refine((v) => v.password === v.confirm, {
			path: ['confirm'],
			message: m.account_password_mismatch()
		});

export const addUserAction = readingFirst(
	'addUser',
	async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(event.request, userForm());
		if (!parsed.data) {
			const fe = { ...parsed.fieldErrors };
			if (fe.name) fe.name = m.security_error_user_name();
			return invalid('addUser', m.security_error_invalid(), fe);
		}
		const { name, password, sudo } = parsed.data;
		if (await knownUser(name))
			return invalid('addUser', m.security_error_user_exists(), {
				name: m.security_error_user_exists()
			});
		return guarded(event, AREA, 'user.create', name, async () => {
			await createShellUser({ name, password, sudo: sudo === 'true' });
			return { name };
		});
	}
);

export const deleteUserAction = readingFirst(
	'deleteUser',
	async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(
			event.request,
			z.object({ name: unixName, removeHome: z.enum(['1']).optional() }).strict()
		);
		if (!parsed.data) return invalid('deleteUser', m.security_error_invalid());
		const { name, removeHome } = parsed.data;
		if (name === 'root') return invalid('deleteUser', m.security_error_user_protected());
		if (!(await knownUser(name))) return invalid('deleteUser', m.security_error_user_gone());
		if (await shutsSsh({ removeAdmin: name }))
			return invalid('deleteUser', m.security_error_lockout({ name }));
		return guarded(event, AREA, 'user.delete', name, async () => {
			const r = await refusalSaid(deleteShellUser(name, removeHome === '1'));
			// the account is gone and its folder is not: said, and it stays on the screen
			return {
				name,
				...(r.warning ? { warning: m.security_user_home_left({ name, reason: r.warning }) } : {})
			};
		});
	}
);
