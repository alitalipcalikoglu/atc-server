import * as messages from '#lib/paraglide/messages.js';
import { DEFAULT_NTFY_URL } from '#lib/notifications.js';
import { safeFetch } from '#lib/server/platform/safe-fetch.js';
import { ntfyPriority, plainText, titleLine, truncate } from '#lib/server/notify/render.js';
import { httpOutcome, sendFailure } from './http-outcome.js';
import { httpsOnly, type ChannelAdapter } from './types.js';

const TAGS = {
	critical: ['rotating_light'],
	warning: ['warning'],
	info: ['information_source']
} as const;

export const ntfy: ChannelAdapter<'ntfy'> = {
	fromForm: (field) => ({
		baseUrl: field('baseUrl').trim() || DEFAULT_NTFY_URL,
		topic: field('topic').trim(),
		token: field('token'),
		allowPrivate: field('allowPrivate') === 'true'
	}),
	check: ({ baseUrl, allowPrivate }): Record<string, string> =>
		allowPrivate || httpsOnly(baseUrl) ? {} : { baseUrl: messages.notif_error_https() },
	async send(config, m, ctx) {
		const headers: Record<string, string> = { 'content-type': 'application/json' };
		if (config.token) headers.authorization = `Bearer ${config.token}`;
		else if (config.user)
			headers.authorization = `Basic ${Buffer.from(`${config.user}:${config.password}`).toString('base64')}`;
		const body = JSON.stringify({
			topic: config.topic,
			title: truncate(`[${ctx.hostname}] ${titleLine(m, ctx)}`, 250),
			message: truncate(plainText(m, ctx), 3800),
			priority: ntfyPriority(m),
			tags: m.state === 'resolved' ? ['white_check_mark'] : [...TAGS[m.severity]],
			...(ctx.panelUrl ? { click: ctx.panelUrl } : {})
		});
		try {
			const res = await safeFetch(
				config.baseUrl.replace(/\/+$/, '') + '/',
				{ method: 'POST', headers, body, signal: ctx.signal },
				{
					allowHttp: config.allowHttp || (config.allowPrivate && 'private'),
					allowPrivate: config.allowPrivate
				}
			);
			return httpOutcome(res);
		} catch (e) {
			return sendFailure(e);
		}
	}
};
