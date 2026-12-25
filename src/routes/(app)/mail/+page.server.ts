import { requireSudo } from '#lib/server/auth/guard.js';
import {
	mailInstallAction,
	mailRemoveAction,
	mailSwitchAction,
	mailView
} from '#lib/server/mail/actions.js';
import { REFRESH } from '#lib/refresh.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	event.depends(REFRESH.mail);
	requireSudo(event);
	return { mail: await mailView(event) };
};

export const actions: Actions = {
	install: mailInstallAction,
	switch: mailSwitchAction,
	remove: mailRemoveAction
};
