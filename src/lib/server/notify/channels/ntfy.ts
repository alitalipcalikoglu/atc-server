import { safeFetch } from '#lib/server/notify/safe-fetch.js';
import { ntfyPriority, plainText, titleLine, truncate } from '#lib/server/notify/render.js';
import { httpOutcome, sendFailure } from './http-outcome.js';
import type { ChannelAdapter } from './types.js';

const TAGS = {
	critical: ['rotating_light'],
	warning: ['warning'],
	info: ['information_source']
} as const;

export const ntfy: ChannelAdapter<'ntfy'> = {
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
				{ allowHttp: config.allowHttp, allowPrivate: config.allowPrivate }
			);
			return httpOutcome(res);
		} catch (e) {
			return sendFailure(e);
		}
	}
};
