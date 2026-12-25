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
	mailDomainAddAction,
	mailDomainRemoveAction
} from '#lib/server/mail/edit-actions.js';
import { MAIL_TABS, type MailTab } from '#lib/mail.js';
import { REFRESH } from '#lib/refresh.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	event.depends(REFRESH.mail);
	requireSudo(event);
	const t = event.url.searchParams.get('tab');
	const tab: MailTab = MAIL_TABS.find((x) => x === t) ?? 'accounts';
	return { tab, mail: await mailView(event) };
};

export const actions: Actions = {
	install: mailInstallAction,
	switch: mailSwitchAction,
	remove: mailRemoveAction,
	domainAdd: mailDomainAddAction,
	domainRemove: mailDomainRemoveAction,
	accountAdd: mailAccountAddAction,
	accountPassword: mailAccountPasswordAction,
	accountQuota: mailAccountQuotaAction,
	accountRemove: mailAccountRemoveAction,
	aliasSave: mailAliasSaveAction,
	aliasRemove: mailAliasRemoveAction
};
