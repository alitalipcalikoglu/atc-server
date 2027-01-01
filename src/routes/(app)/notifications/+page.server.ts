import { mayChange } from '#lib/server/auth/access.js';
import { forReader } from '#lib/server/auth/reader.js';
import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import {
	channelDeleteAction,
	channelFlagAction,
	channelClearAction,
	channelRetryAction,
	channelSaveAction,
	channelTestAction,
	eventResolveAction,
	eventSilenceAction,
	eventsClearAction,
	eventTestAction,
	heartbeatRemoveAction,
	heartbeatSaveAction,
	pushKeysAction,
	pushRemoveAction,
	ruleFlagAction,
	rulesSaveAction
} from '#lib/server/notify/notification-actions.js';
import { loadNotifications } from '#lib/server/notify/notification-view.js';
import { NOTIFICATION_TABS, SEVERITY_FILTERS } from '#lib/notifications.js';
import type { Actions, PageServerLoad } from './$types';
import { REFRESH } from '#lib/refresh.js';

export const load: PageServerLoad = (event) => {
	event.depends(REFRESH.notifications);
	requireSudo(event);
	const tab = z
		.enum(NOTIFICATION_TABS)
		.catch('channels')
		.parse(event.url.searchParams.get('tab') ?? undefined);
	const severity = z
		.enum(SEVERITY_FILTERS)
		.catch('all')
		.parse(event.url.searchParams.get('severity') ?? undefined);
	return forReader(event, { tab, severity, ...loadNotifications(tab, severity, mayChange(event)) });
};

export const actions: Actions = {
	channelSave: channelSaveAction,
	channelFlag: channelFlagAction,
	channelTest: channelTestAction,
	channelDelete: channelDeleteAction,
	channelRetry: channelRetryAction,
	channelClear: channelClearAction,
	rulesSave: rulesSaveAction,
	ruleFlag: ruleFlagAction,
	heartbeatSave: heartbeatSaveAction,
	heartbeatRemove: heartbeatRemoveAction,
	eventResolve: eventResolveAction,
	eventSilence: eventSilenceAction,
	eventsClear: eventsClearAction,
	eventTest: eventTestAction,
	pushKeys: pushKeysAction,
	pushRemove: pushRemoveAction
};
