import { requireSudo } from '#lib/server/auth/guard.js';
import {
	mailFreePortsAction,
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
	mailDomainRemoveAction,
	mailQueueAction,
	mailRelayAction,
	mailScoreAction,
	mailTestAction,
	mailUnbanAction
} from '#lib/server/mail/edit-actions.js';
import { MAIL_TABS, type MailTab } from '#lib/mail.js';
import { dnsSettings } from '#lib/server/dns/provider.js';
import { mailScore } from '#lib/server/mail/measure.js';
import { mailReports } from '#lib/server/mail/reports.js';
import { mailQueue } from '#lib/server/mail/sending.js';
import { mailBans, shownSizes } from '#lib/server/mail/watch.js';
import { webmailView } from '#lib/server/mail/webmail.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import { pageReads } from '#lib/server/platform/reads.js';
import { REFRESH } from '#lib/refresh.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	event.depends(REFRESH.mail);
	requireSudo(event);
	const t = event.url.searchParams.get('tab');
	const tab: MailTab = MAIL_TABS.find((x) => x === t) ?? 'accounts';
	const reads = pageReads('mail');
	const mail = await mailView(event);
	const asked = event.url.searchParams.get('domain');
	const domain = mail.domains.find((d) => d.domain === asked) ?? mail.domains[0];
	const running = mail.server?.state === 'running' || mail.server?.state === 'unhealthy';
	const score = tab === 'score' ? mailScore() : null;
	const [bans, webmail] = await Promise.all([
		tab === 'server' && running ? reads.or(mailBans(), null, 'mail.bans') : null,
		tab === 'server' && mail.server
			? reads.or(webmailView(getLocale()), null, 'mail.webmail')
			: null
	]);
	return {
		tab,
		mail,
		dnsReady: dnsSettings() !== null,
		// its records are asked for by the tab itself (/api/mail/dns)
		dnsOf: domain?.domain ?? null,
		queue:
			tab === 'sending' && mail.server?.enabled
				? await reads.or(mailQueue(), null, 'mail.queue')
				: null,
		// how full the mailboxes are, by address
		sizes:
			tab === 'accounts' && running
				? await reads.or(
						shownSizes(mail.accounts.map((a) => a.address)).then(Object.fromEntries<number>),
						null,
						'mail.boxes'
					)
				: null,
		bans,
		webmail,
		score,
		reports: score ? mailReports(score.v4) : [],
		unread: reads.error
	};
};

export const actions: Actions = {
	install: mailInstallAction,
	freePorts: mailFreePortsAction,
	switch: mailSwitchAction,
	remove: mailRemoveAction,
	dnsWrite: mailDnsWriteAction,
	relay: mailRelayAction,
	test: mailTestAction,
	queue: mailQueueAction,
	score: mailScoreAction,
	unban: mailUnbanAction,
	domainAdd: mailDomainAddAction,
	domainRemove: mailDomainRemoveAction,
	accountAdd: mailAccountAddAction,
	accountPassword: mailAccountPasswordAction,
	accountQuota: mailAccountQuotaAction,
	accountRemove: mailAccountRemoveAction,
	aliasSave: mailAliasSaveAction,
	aliasRemove: mailAliasRemoveAction
};
