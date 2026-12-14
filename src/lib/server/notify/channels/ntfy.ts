import { safeFetch, UnsafeTargetError } from '#lib/server/notify/safe-fetch.js';
import { ntfyPriority, plainText, truncate } from '#lib/server/notify/render.js';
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
			title: truncate(
				`[${ctx.hostname}] ${m.state === 'resolved' ? 'Resolved: ' : ''}${m.title}`,
				250
			),
			message: truncate(plainText(m, ctx), 3800),
			priority: ntfyPriority(m),
			tags: m.state === 'resolved' ? ['white_check_mark'] : [...TAGS[m.severity]],
			...(ctx.panelUrl ? { click: ctx.panelUrl } : {})
		});
		try {
			const res = await safeFetch(
				config.baseUrl.replace(/\/+$/, '') + '/',
				{ method: 'POST', headers, body },
				{ allowHttp: config.allowHttp, allowPrivate: config.allowPrivate }
			);
			if (res.status >= 200 && res.status < 300) return { ok: true };
			const permanent =
				res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429;
			return { ok: false, error: `HTTP ${res.status} ${res.text.slice(0, 200)}`.trim(), permanent };
		} catch (e) {
			return {
				ok: false,
				error: e instanceof Error ? e.message : String(e),
				permanent: e instanceof UnsafeTargetError
			};
		}
	}
};
