import * as messages from '#lib/paraglide/messages.js';
import { createHmac, randomUUID } from 'node:crypto';
import { safeFetch } from '#lib/server/platform/safe-fetch.js';
import { say } from '#lib/server/notify/text.js';
import { httpOutcome, sendFailure } from './http-outcome.js';
import { httpsOnly, type ChannelAdapter } from './types.js';

export function webhookBody(
	m: Parameters<ChannelAdapter<'webhook'>['send']>[1],
	ctx: Parameters<ChannelAdapter<'webhook'>['send']>[2]
) {
	return {
		event:
			m.state === 'resolved'
				? 'alert.resolved'
				: m.state === 'firing'
					? 'alert.firing'
					: m.kind === 'test'
						? 'test'
						: 'event',
		kind: m.kind,
		key: m.key,
		severity: m.severity,
		state: m.state,
		title: m.title,
		body: m.body,
		data: m.data,
		at: m.at,
		host: ctx.hostname,
		app: ctx.appName,
		url: ctx.panelUrl,
		digest: m.digest?.map((d) => ({
			kind: d.kind,
			key: d.key,
			severity: d.severity,
			state: d.state,
			title: d.title,
			body: d.body,
			at: d.at
		}))
	};
}

export const sign = (secret: string, timestamp: string, raw: string) =>
	`sha256=${createHmac('sha256', secret).update(`${timestamp}.${raw}`).digest('hex')}`;

export const webhook: ChannelAdapter<'webhook'> = {
	fromForm: (field) => ({
		url: field('url').trim(),
		secret: field('secret'),
		allowPrivate: field('allowPrivate') === 'true'
	}),
	check: ({ url, allowPrivate }): Record<string, string> =>
		allowPrivate || httpsOnly(url) ? {} : { url: messages.notif_error_https() },
	async send(config, m, ctx) {
		const raw = JSON.stringify(webhookBody(m, ctx));
		const timestamp = String(Math.floor(Date.now() / 1000));
		const headers: Record<string, string> = {
			'content-type': 'application/json; charset=utf-8',
			'x-atc-event': m.state === 'resolved' ? 'alert.resolved' : 'alert.firing',
			// the same id on every retry of this delivery: the receiver drops repeats by it
			'x-atc-delivery': ctx.deliveryId ?? randomUUID(),
			'x-atc-timestamp': timestamp
		};
		if (config.secret) headers['x-atc-signature-256'] = sign(config.secret, timestamp, raw);
		try {
			const res = await safeFetch(
				config.url,
				{ method: 'POST', headers, body: raw, signal: ctx.signal },
				{
					allowHttp: config.allowHttp || (config.allowPrivate && 'private'),
					allowPrivate: config.allowPrivate
				}
			);
			if (res.status >= 200 && res.status < 300) return { ok: true, detail: `HTTP ${res.status}` };
			if (res.status === 410) return { ok: false, error: say('receiver_gone'), permanent: true };
			return httpOutcome(res);
		} catch (e) {
			return sendFailure(e);
		}
	}
};
