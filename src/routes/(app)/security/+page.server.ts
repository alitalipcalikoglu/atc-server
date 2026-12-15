import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import {
	addKeyAction,
	addRuleAction,
	addUserAction,
	banAction,
	deleteRuleAction,
	deleteUserAction,
	fail2banConfigAction,
	firewallAction,
	installFail2banAction,
	passwordAction,
	removeKeyAction,
	sshAction,
	sudoAction
} from '#lib/server/security-actions.js';
import { loadSecurity } from '#lib/server/security-view.js';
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
	return { tab, ...(await loadSecurity(tab)) };
};

export const actions: Actions = {
	firewall: firewallAction,
	addRule: addRuleAction,
	deleteRule: deleteRuleAction,
	ssh: sshAction,
	password: passwordAction,
	addUser: addUserAction,
	deleteUser: deleteUserAction,
	sudo: sudoAction,
	addKey: addKeyAction,
	removeKey: removeKeyAction,
	f2bInstall: installFail2banAction,
	f2bConfig: fail2banConfigAction,
	ban: banAction
};
