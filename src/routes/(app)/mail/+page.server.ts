import { requireSudo } from '#lib/server/auth/guard.js';
import {
	mailInstallAction,
	mailRemoveAction,
	mailSwitchAction,
	mailView
} from '#lib/server/mail/actions.js';
import {
	mailAccountAddAction,
	mailAccountPasswordAction,
	mailAccountQuotaAction,
	mailAccountRemoveAction,
	mailAliasRemoveAction,
	mailAliasSaveAction,
	mailDnsWriteAction,
	mailDomainAddAction,
	mailDomainRemoveAction
} from '#lib/server/mail/edit-actions.js';
import { MAIL_TABS, type MailTab } from '#lib/mail.js';
import { mailDns } from '#lib/server/mail/dns.js';
import { dnsSettings } from '#lib/server/dns/provider.js';
import { REFRESH } from '#lib/refresh.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	event.depends(REFRESH.mail);
	requireSudo(event);
	const t = event.url.searchParams.get('tab');
	const tab: MailTab = MAIL_TABS.find((x) => x === t) ?? 'accounts';
	const mail = await mailView(event);
	const asked = event.url.searchParams.get('domain');
	const domain = mail.domains.find((d) => d.domain === asked) ?? mail.domains[0];
	return {
		tab,
		mail,
		dnsReady: dnsSettings() !== null,
		dns: tab === 'dns' && domain ? await mailDns(domain.domain) : null
	};
};

export const actions: Actions = {
	install: mailInstallAction,
	switch: mailSwitchAction,
	remove: mailRemoveAction,
	dnsWrite: mailDnsWriteAction,
	domainAdd: mailDomainAddAction,
	domainRemove: mailDomainRemoveAction,
	accountAdd: mailAccountAddAction,
	accountPassword: mailAccountPasswordAction,
	accountQuota: mailAccountQuotaAction,
	accountRemove: mailAccountRemoveAction,
	aliasSave: mailAliasSaveAction,
	aliasRemove: mailAliasRemoveAction
};
