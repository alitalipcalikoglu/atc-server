// Form actions of the mail page for domains, mailboxes and aliases.
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { guarded, invalid, startAudited, type Outcome } from '#lib/server/platform/action-kit.js';
import { encryptSecret } from '#lib/server/crypto.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { parseForm } from '#lib/server/platform/forms.js';
import {
	isMailAddress,
	MAIL_ALIAS_TARGETS,
	MAIL_PASSWORD_MAX,
	MAIL_PASSWORD_MIN,
	MAIL_QUOTA_MAX_MB,
	MAIL_RELAY_PORTS,
	mailDomainOf
} from '#lib/mail.js';
import { diskLimitMb } from '#lib/apps.js';
import { typedDomain } from '#lib/server/caddy/site-schema.js';
import { isDomain } from '#lib/store.js';
import * as m from '#lib/paraglide/messages.js';
import {
	addAccount,
	addDomain,
	removeAccount,
	removeAlias,
	removeDomain,
	saveAlias,
	setAccountPassword,
	setAccountQuota,
	setRelay
} from './edit.js';
import { actOnQueue, testMail } from './sending.js';
import { writeMailDns } from './dns.js';
import { measureMail } from './measure.js';
import { collectReports } from './reports.js';
import { liftBan } from './watch.js';
import { mailWorkRunning } from './service.js';
import { boxesLeft, getMail, listAccounts, listAliases, listDomains } from './store.js';

const AREA = 'mail';
const name = z.string().trim().toLowerCase().max(254);
const domainName = z.string().max(253).transform(typedDomain);
const password = z.string().max(1000);
type Errors = Record<string, string>;

/** Reads the form; refused without a mail server and while it is being set up, switched or removed. */
async function mailForm<T extends z.ZodRawShape>(event: RequestEvent, kind: string, shape: T) {
	requireSudo(event);
	const p = await parseForm(event.request, z.object(shape).strict());
	if (!p.data) return { refused: invalid(kind, m.error_form_invalid(), p.fieldErrors) };
	if (!getMail()) return { refused: invalid(kind, m.mail_error_none()) };
	if (mailWorkRunning()) return { refused: invalid(kind, m.mail_error_busy()) };
	return { data: p.data };
}
const badFields = (kind: string, errors: Errors): Outcome | null =>
	Object.keys(errors).length ? invalid(kind, m.error_form_invalid(), errors) : null;

const passwordShape = { password, confirm: password };
const passwordError = (d: { password: string; confirm: string }): Errors => {
	if (d.password.length < MAIL_PASSWORD_MIN || d.password.length > MAIL_PASSWORD_MAX)
		return { password: m.mail_error_password({ min: MAIL_PASSWORD_MIN, max: MAIL_PASSWORD_MAX }) };
	return d.password === d.confirm ? {} : { confirm: m.account_password_mismatch() };
};
const quotaShape = { quota: z.string().max(20), quotaUnit: z.enum(['MB', 'GB']) };
/** Empty: no limit (null). */
const readQuota = (d: { quota: string; quotaUnit: string }) => {
	const quotaMb = diskLimitMb(d.quota, d.quotaUnit);
	const bad = quotaMb !== null && !(quotaMb >= 1 && quotaMb <= MAIL_QUOTA_MAX_MB);
	return { quotaMb, errors: (bad ? { quota: m.mail_error_quota() } : {}) as Errors };
};
/** What is wrong with a new address: its domain, its form, or that it is taken. */
function newAddress(address: string): Errors {
	if (!listDomains().some((d) => d.domain === mailDomainOf(address)))
		return { domain: m.mail_error_domain_unknown() };
	if (!isMailAddress(address)) return { name: m.mail_error_name() };
	if (listAccounts().some((a) => a.address === address))
		return { name: m.mail_error_address_account({ address }) };
	if (listAliases().some((a) => a.source === address))
		return { name: m.mail_error_address_alias({ address }) };
	return {};
}
const accountThere = (address: string): boolean =>
	listAccounts().some((a) => a.address === address);

export async function mailDomainAddAction(event: RequestEvent): Promise<Outcome> {
	const kind = 'domainAdd';
	const { data, refused } = await mailForm(event, kind, { domain: domainName });
	if (refused) return refused;
	const { domain } = data;
	const errors: Errors = {};
	if (!isDomain(domain)) errors.domain = m.mail_error_domain();
	else if (domain === getMail()?.hostname) errors.domain = m.mail_error_domain_host();
	else if (listDomains().some((d) => d.domain === domain))
		errors.domain = m.mail_error_domain_there();
	return badFields(kind, errors) ?? guarded(event, AREA, kind, domain, () => addDomain(domain));
}

export async function mailDomainRemoveAction(event: RequestEvent): Promise<Outcome> {
	const kind = 'domainRemove';
	const { data, refused } = await mailForm(event, kind, { domain: domainName });
	if (refused) return refused;
	const { domain } = data;
	if (!listDomains().some((d) => d.domain === domain))
		return invalid(kind, m.mail_error_domain_unknown());
	if ([...listAccounts(), ...listAliases()].some((r) => r.domain === domain))
		return invalid(kind, m.mail_error_domain_used());
	return guarded(event, AREA, kind, domain, () => removeDomain(domain));
}

export async function mailAccountAddAction(event: RequestEvent): Promise<Outcome> {
	const kind = 'accountAdd';
	const { data, refused } = await mailForm(event, kind, {
		name,
		domain: domainName,
		...passwordShape,
		...quotaShape
	});
	if (refused) return refused;
	const address = `${data.name}@${data.domain}`;
	const quota = readQuota(data);
	const errors = { ...newAddress(address), ...passwordError(data), ...quota.errors };
	if (boxesLeft().includes(address)) errors.name = m.mail_error_address_removing({ address });
	return (
		badFields(kind, errors) ??
		guarded(event, AREA, kind, address, () =>
			addAccount({ address, password: data.password, quotaMb: quota.quotaMb })
		)
	);
}

export async function mailAccountPasswordAction(event: RequestEvent): Promise<Outcome> {
	const kind = 'accountPassword';
	const { data, refused } = await mailForm(event, kind, { address: name, ...passwordShape });
	if (refused) return refused;
	const { address } = data;
	if (!accountThere(address)) return invalid(kind, m.mail_error_account_unknown());
	return (
		badFields(kind, passwordError(data)) ??
		guarded(event, AREA, kind, address, () => setAccountPassword(address, data.password))
	);
}

export async function mailAccountQuotaAction(event: RequestEvent): Promise<Outcome> {
	const kind = 'accountQuota';
	const { data, refused } = await mailForm(event, kind, {
		address: name,
		...quotaShape
	});
	if (refused) return refused;
	const { address } = data;
	if (!accountThere(address)) return invalid(kind, m.mail_error_account_unknown());
	const { quotaMb, errors } = readQuota(data);
	return (
		badFields(kind, errors) ??
		guarded(event, AREA, kind, address, () => setAccountQuota(address, quotaMb), { quotaMb })
	);
}

export async function mailAccountRemoveAction(event: RequestEvent): Promise<Outcome> {
	const kind = 'accountRemove';
	const { data, refused } = await mailForm(event, kind, { address: name });
	if (refused) return refused;
	const { address } = data;
	if (!accountThere(address)) return invalid(kind, m.mail_error_account_unknown());
	// without a mailbox the mail server shuts itself down
	if (listAccounts().length === 1) return invalid(kind, m.mail_error_last_account());
	const used = listAliases().filter((a) => a.target.split(',').includes(address));
	if (used.length)
		return invalid(
			kind,
			m.mail_error_account_used({ names: used.map((a) => a.source).join(', ') })
		);
	return guarded(event, AREA, kind, address, () => removeAccount(address));
}

export async function mailAliasSaveAction(event: RequestEvent): Promise<Outcome> {
	const kind = 'aliasSave';
	const { data, refused } = await mailForm(event, kind, {
		name,
		domain: domainName,
		targets: z.string().toLowerCase().max(6000),
		edit: z.enum(['true', 'false'])
	});
	if (refused) return refused;
	const source = `${data.name}@${data.domain}`;
	const targets = [...new Set(data.targets.split(/[\s,;]+/).filter(Boolean))];
	let errors: Errors = {};
	if (data.edit === 'false') errors = newAddress(source);
	else if (!listAliases().some((a) => a.source === source))
		return invalid(kind, m.mail_error_alias_unknown());
	const bad = targets.filter((t) => !isMailAddress(t, true));
	if (!targets.length) errors.targets = m.mail_error_targets_none();
	else if (bad.length) errors.targets = m.mail_error_targets({ names: bad.join(', ') });
	else if (targets.length > MAIL_ALIAS_TARGETS)
		errors.targets = m.mail_error_targets_many({ max: MAIL_ALIAS_TARGETS });
	else if (targets.includes(source)) errors.targets = m.mail_error_targets_self();
	return (
		badFields(kind, errors) ??
		guarded(event, AREA, kind, source, () => saveAlias(source, targets), { targets })
	);
}

export async function mailAliasRemoveAction(event: RequestEvent): Promise<Outcome> {
	const kind = 'aliasRemove';
	const { data, refused } = await mailForm(event, kind, { source: name });
	if (refused) return refused;
	const { source } = data;
	if (!listAliases().some((a) => a.source === source))
		return invalid(kind, m.mail_error_alias_unknown());
	return guarded(event, AREA, kind, source, () => removeAlias(source));
}

export async function mailDnsWriteAction(event: RequestEvent): Promise<Outcome> {
	const kind = 'dnsWrite';
	const { data, refused } = await mailForm(event, kind, {
		domain: domainName,
		stamp: z.string().regex(/^[0-9a-f]{32}$/)
	});
	if (refused) return refused;
	const { domain, stamp } = data;
	if (!listDomains().some((d) => d.domain === domain))
		return invalid(kind, m.mail_error_domain_unknown());
	return guarded(event, AREA, kind, domain, () => writeMailDns(domain, stamp));
}

/** The password of the sending service stays when it is left empty and the account is the same. */
export async function mailRelayAction(event: RequestEvent): Promise<Outcome> {
	const kind = 'relay';
	const { data, refused } = await mailForm(event, kind, {
		mode: z.enum(['direct', 'relay']),
		host: domainName.optional(),
		port: z.coerce.number().int().optional(),
		user: z.string().trim().max(256).optional(),
		password: z.string().max(1000).optional()
	});
	if (refused) return refused;
	if (data.mode === 'direct') return guarded(event, AREA, kind, 'direct', () => setRelay(null));
	const { host = '', port = 0, user = '', password: secret = '' } = data;
	const now = getMail()?.relay;
	const errors: Errors = {};
	if (!isDomain(host)) errors.host = m.mail_error_relay_host();
	if (!MAIL_RELAY_PORTS.some((p) => p === port)) errors.port = m.mail_error_relay_port();
	// written to a file of lines, name and password apart by the first colon
	if (!/^[!-9;-~]+$/.test(user)) errors.user = m.mail_error_relay_user();
	const same = now?.host === host && now.user === user;
	if (secret ? !/^[!-~]([ -~]*[!-~])?$/.test(secret) : !same)
		errors.password = m.mail_error_relay_password();
	return (
		badFields(kind, errors) ??
		guarded(event, AREA, kind, host, () =>
			setRelay({
				host,
				port,
				user,
				passwordEnc: secret ? encryptSecret(secret) : now!.passwordEnc
			})
		)
	);
}

export async function mailTestAction(event: RequestEvent): Promise<Outcome> {
	const kind = 'test';
	const { data, refused } = await mailForm(event, kind, { from: name, to: name });
	if (refused) return refused;
	const { from, to } = data;
	const errors: Errors = {};
	if (!accountThere(from)) errors.from = m.mail_error_test_account();
	if (!isMailAddress(to, true)) errors.to = m.mail_error_address();
	if (!getMail()?.enabled) return invalid(kind, m.mail_error_off());
	return (
		badFields(kind, errors) ??
		startAudited(event, AREA, kind, to, () => testMail(from, to), m.mail_error_busy())
	);
}

export async function mailQueueAction(event: RequestEvent): Promise<Outcome> {
	const kind = 'queue';
	const { data, refused } = await mailForm(event, kind, {
		action: z.enum(['flush', 'delete']),
		id: z
			.string()
			.regex(/^[0-9A-Za-z]{5,24}$/)
			.optional()
	});
	if (refused) return refused;
	const { action, id = null } = data;
	return guarded(event, AREA, `${kind}.${action}`, id ?? 'all', () => actOnQueue(action, id));
}

export async function mailUnbanAction(event: RequestEvent): Promise<Outcome> {
	const kind = 'unban';
	const { data, refused } = await mailForm(event, kind, {
		address: z.union([z.ipv4(), z.ipv6()])
	});
	if (refused) return refused;
	return guarded(event, AREA, kind, data.address, () => liftBan(data.address));
}

export async function mailScoreAction(event: RequestEvent): Promise<Outcome> {
	const kind = 'score';
	const { refused } = await mailForm(event, kind, {});
	if (refused) return refused;
	if (!getMail()?.enabled) return invalid(kind, m.mail_error_off());
	return guarded(event, AREA, kind, getMail()!.hostname, async () => {
		await measureMail();
		await collectReports();
	});
}
