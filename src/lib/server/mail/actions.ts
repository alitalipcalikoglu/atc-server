// Form actions and data of the mail page.
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { guarded, invalid, startAudited, type Outcome } from '#lib/server/platform/action-kit.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { getDb } from '#lib/server/db/index.js';
import { shownContainers } from '#lib/server/docker/docker.js';
import { statusFor } from '#lib/server/docker/docker-actions.js';
import { needsDocker } from '#lib/server/docker/needs-docker.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { domainConflicts, panelSite } from '#lib/server/sites/names.js';
import { listSites } from '#lib/server/sites/site-rows.js';
import {
	isMailAddress,
	MAIL_PASSWORD_MAX,
	MAIL_PASSWORD_MIN,
	mailDomainOf,
	type MailView
} from '#lib/mail.js';
import { typedDomain } from '#lib/server/caddy/site-schema.js';
import { isDomain } from '#lib/store.js';
import { dnsZoneNames } from '#lib/server/dns/accounts.js';
import { zoneOf } from '#lib/server/dns/provider.js';
import * as m from '#lib/paraglide/messages.js';
import { localMail, stopLocalMail } from './local-mail.js';
import { busyMailPorts, installMail, mailState, removeMail, switchMail } from './service.js';
import { countAccounts, getMail, listAccounts, listAliases, listDomains } from './store.js';

const AREA = 'mail';

/** Endings under which names are sold as under a country's own: `com.tr`, `co.uk`. */
const SOLD_UNDER =
	/^(com|co|net|org|gov|edu|ac|gen|web|info|biz|name|k12|bel|av|dr|pol|tel|tv|bbs)\.[a-z]{2}$/;
/**
 * `mail.` before the domain the panel is in: the zone at the DNS provider when it is known, else the
 * panel's name without its first part. The last two parts are not it: `panel.ornek.com.tr` was
 * offered `mail.com.tr`.
 */
export function suggestedMailHost(panel: string | null, zones: readonly string[]): string {
	if (!panel) return '';
	const zone = zoneOf(
		panel,
		zones.map((name) => ({ name }))
	)?.name;
	const above = panel.split('.').slice(1).join('.');
	return `mail.${zone ?? (above.includes('.') && !SOLD_UNDER.test(above) ? above : panel)}`;
}

export async function mailView(event: Pick<RequestEvent, 'cookies'>): Promise<MailView> {
	const s = getMail();
	const docker = await statusFor(event).catch(() => null);
	const containers =
		s?.enabled && docker?.running ? await shownContainers().catch(() => null) : null;
	const panel = panelSite().domain;
	const busyPorts = s ? [] : await busyMailPorts();
	const accounts = listAccounts();
	const aliases = listAliases();
	const inDomain = (rows: readonly { domain: string }[], d: string) =>
		rows.filter((r) => r.domain === d).length;
	return {
		dockerReady: docker ? docker.installed && docker.running : null,
		server: s
			? {
					hostname: s.hostname,
					enabled: s.enabled,
					state: mailState(s.enabled, containers),
					cert: s.cert,
					relay: s.relay ? { host: s.relay.host, port: s.relay.port, user: s.relay.user } : null
				}
			: null,
		kept: s ? 0 : accounts.length,
		domains: s
			? listDomains().map(({ domain }) => ({
					domain,
					accounts: inDomain(accounts, domain),
					aliases: inDomain(aliases, domain)
				}))
			: [],
		accounts: s
			? accounts
					.map(({ address, quotaMb }) => ({ address, quotaMb }))
					.sort((a, b) => a.address.localeCompare(b.address))
			: [],
		aliases: s ? aliases.map(({ source, target }) => ({ source, targets: target.split(',') })) : [],
		busyPorts,
		// without an answer the ports are named all the same
		localMail: busyPorts.length ? await localMail().catch(() => []) : [],
		suggestedHost: suggestedMailHost(panel, dnsZoneNames())
	};
}

export async function mailInstallAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const kind = 'mailInstall';
	const p = await parseForm(
		event.request,
		z
			.object({
				hostname: z.string().max(253).transform(typedDomain),
				address: z.string().trim().toLowerCase().max(254).optional(),
				password: z.string().max(1000).optional(),
				confirm: z.string().max(1000).optional()
			})
			.strict()
	);
	if (!p.data) return invalid(kind, m.error_form_invalid(), p.fieldErrors);
	if (getMail()) return invalid(kind, m.mail_error_exists());
	const { hostname, address = '', password = '', confirm = '' } = p.data;
	const errors: Record<string, string> = {};
	if (!isDomain(hostname) || hostname.split('.').length < 3)
		errors.hostname = m.mail_error_hostname();
	else if (domainConflicts([hostname], listSites(), undefined, panelSite(), getDb()).length)
		errors.hostname = m.sites_error_domain_taken({ domains: hostname });
	else if (listDomains().some((d) => d.domain === hostname))
		errors.hostname = m.mail_error_hostname_is_domain();
	// mailboxes an earlier removal kept: the server starts with those
	const first = countAccounts() === 0;
	if (first) {
		if (!isMailAddress(address)) errors.address = m.mail_error_address();
		else if (mailDomainOf(address) === hostname) errors.address = m.mail_error_address_host();
		if (password.length < MAIL_PASSWORD_MIN || password.length > MAIL_PASSWORD_MAX)
			errors.password = m.mail_error_password({ min: MAIL_PASSWORD_MIN, max: MAIL_PASSWORD_MAX });
		else if (password !== confirm) errors.confirm = m.account_password_mismatch();
	}
	if (Object.keys(errors).length) return invalid(kind, m.error_form_invalid(), errors);
	const noDocker = await needsDocker(kind, statusFor(event));
	if (noDocker) return noDocker;
	const busy = await busyMailPorts();
	if (busy.length) return invalid(kind, m.mail_error_ports({ ports: busy.join(', ') }));
	return guarded(event, AREA, 'install', hostname, async () => ({
		jobId: (await installMail({ hostname, first: first ? { address, password } : null })).id
	}));
}

/** Switches off the mail program the server came with, so that the ports are free for the set-up. */
export async function mailFreePortsAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const kind = 'mailFreePorts';
	if (getMail()) return invalid(kind, m.mail_error_exists());
	const names = (await localMail()).map((p) => p.name).join(', ');
	if (!names) return invalid(kind, m.mail_error_local_none());
	return guarded(event, AREA, 'freePorts', names, async () => {
		const left = await stopLocalMail(busyMailPorts);
		if (left.length) throw new Error(m.mail_error_ports({ ports: left.join(', ') }));
	});
}

export async function mailSwitchAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(event.request, z.object({ on: z.enum(['true', 'false']) }).strict());
	const s = getMail();
	if (!p.data || !s) return invalid('mailSwitch', m.mail_error_none());
	const on = p.data.on === 'true';
	if (on && !s.enabled) {
		const busy = await busyMailPorts();
		if (busy.length) return invalid('mailSwitch', m.mail_error_ports({ ports: busy.join(', ') }));
	}
	return startAudited(
		event,
		AREA,
		on ? 'start' : 'stop',
		s.hostname,
		() => switchMail(on),
		m.mail_error_busy()
	);
}

export async function mailRemoveAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(
		event.request,
		z
			.object({
				removeData: z.enum(['true', 'false']),
				removeDns: z.enum(['true', 'false']),
				stamp: z.union([z.literal(''), z.string().regex(/^[0-9a-f]{32}$/)])
			})
			.strict()
	);
	const s = getMail();
	if (!p.data || !s) return invalid('mailRemove', m.mail_error_none());
	const data = p.data.removeData === 'true';
	const dns = p.data.removeDns === 'true' ? p.data.stamp : null;
	if (dns === '') return invalid('mailRemove', m.mail_dns_moved());
	return startAudited(
		event,
		AREA,
		'remove',
		s.hostname,
		() => removeMail({ data, dns }),
		m.mail_error_busy(),
		{ removeData: data, removeDns: dns !== null }
	);
}
