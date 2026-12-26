import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import {
	addKeyAction,
	generateKeyAction,
	addRuleAction,
	addUserAction,
	banAction,
	deleteRuleAction,
	deleteUserAction,
	fail2banActiveAction,
	fail2banConfigAction,
	firewallAction,
	installFail2banAction,
	keepChangeAction,
	passwordAction,
	removeKeyAction,
	sshAction,
	sudoAction,
	undoChangeAction
} from '#lib/server/security/security-actions.js';
import { loadSecurity, refreshingFindings } from '#lib/server/security/security-view.js';
import { SECURITY_TABS } from '#lib/security.js';
import type { Actions, PageServerLoad } from './$types';
import { REFRESH } from '#lib/refresh.js';

export const load: PageServerLoad = async (event) => {
	event.depends(REFRESH.security);
	requireSudo(event);
	const tab = z
		.enum(SECURITY_TABS)
		.catch('overview')
		.parse(event.url.searchParams.get('tab') ?? undefined);
	// the fail2ban never-banned list offers the address this page is opened from
	const q = (event.url.searchParams.get('q') ?? '').slice(0, 100);
	return { tab, q, clientIp: event.getClientAddress(), ...(await loadSecurity(tab, q)) };
};

// every action changes what the home banner counts: the cached findings are dropped after it
export const actions: Actions = {
	firewall: refreshingFindings(firewallAction),
	addRule: refreshingFindings(addRuleAction),
	deleteRule: refreshingFindings(deleteRuleAction),
	ssh: refreshingFindings(sshAction),
	keepChange: refreshingFindings(keepChangeAction),
	undoChange: refreshingFindings(undoChangeAction),
	password: refreshingFindings(passwordAction),
	addUser: refreshingFindings(addUserAction),
	deleteUser: refreshingFindings(deleteUserAction),
	sudo: refreshingFindings(sudoAction),
	addKey: refreshingFindings(addKeyAction),
	generateKey: refreshingFindings(generateKeyAction),
	removeKey: refreshingFindings(removeKeyAction),
	f2bInstall: refreshingFindings(installFail2banAction),
	f2bActive: refreshingFindings(fail2banActiveAction),
	f2bConfig: refreshingFindings(fail2banConfigAction),
	ban: refreshingFindings(banAction)
};
