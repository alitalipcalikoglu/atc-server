import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import {
	channelDeleteAction,
	channelFlagAction,
	channelRetryAction,
	channelSaveAction,
	channelTestAction,
	eventResolveAction,
	eventsClearAction,
	eventTestAction,
	pushRemoveAction,
	ruleFlagAction,
	rulesSaveAction
} from '#lib/server/notification-actions.js';
import { loadNotifications } from '#lib/server/notification-view.js';
import { NOTIFICATION_TABS, SEVERITY_FILTERS } from '#lib/notifications.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = (event) => {
	requireSudo(event);
	const tab = z
		.enum(NOTIFICATION_TABS)
		.catch('channels')
		.parse(event.url.searchParams.get('tab') ?? undefined);
	const severity = z
		.enum(SEVERITY_FILTERS)
		.catch('all')
		.parse(event.url.searchParams.get('severity') ?? undefined);
	return { tab, severity, ...loadNotifications(tab, severity) };
};

export const actions: Actions = {
	channelSave: channelSaveAction,
	channelFlag: channelFlagAction,
	channelTest: channelTestAction,
	channelDelete: channelDeleteAction,
	channelRetry: channelRetryAction,
	rulesSave: rulesSaveAction,
	ruleFlag: ruleFlagAction,
	eventResolve: eventResolveAction,
	eventsClear: eventsClearAction,
	eventTest: eventTestAction,
	pushRemove: pushRemoveAction
};
