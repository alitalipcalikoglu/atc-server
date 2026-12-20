import { safeFetch } from '#lib/server/notify/safe-fetch.js';
import { telegramHtml } from '#lib/server/notify/render.js';
import type { ChannelAdapter } from './types.js';

type TgResponse = {
	ok: boolean;
	description?: string;
	error_code?: number;
	parameters?: { retry_after?: number };
};

export const telegram: ChannelAdapter<'telegram'> = {
	async send(config, m, ctx) {
		const body = JSON.stringify({
			chat_id: /^-?\d+$/.test(config.chatId) ? Number(config.chatId) : config.chatId,
			text: telegramHtml(m, ctx),
			parse_mode: 'HTML',
			disable_notification: config.silent || m.state === 'resolved',
			link_preview_options: { is_disabled: true }
		});
		try {
			const res = await safeFetch(
				`https://api.telegram.org/bot${config.botToken}/sendMessage`,
				{
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body,
					signal: ctx.signal
				},
				{ hostSuffixes: ['api.telegram.org'] }
			);
			let parsed: TgResponse | null = null;
			try {
				parsed = JSON.parse(res.text) as TgResponse;
			} catch {
				/* not json */
			}
			if (res.status === 200 && parsed?.ok) return { ok: true };
			const code = parsed?.error_code ?? res.status;
			const description = parsed?.description ?? res.text.slice(0, 200);
			// 400 bad chat/markup, 401/403 bad token or bot blocked: retrying will not help
			return {
				ok: false,
				error: `Telegram ${code}: ${description}`.replace(config.botToken, '***'),
				permanent: code === 400 || code === 401 || code === 403 || code === 404
			};
		} catch (e) {
			return {
				ok: false,
				error: (e instanceof Error ? e.message : String(e)).replace(config.botToken, '***')
			};
		}
	}
};

/** `getMe` for the "test connection" button: returns the bot username. */
export async function telegramBotName(botToken: string): Promise<string> {
	const res = await safeFetch(
		`https://api.telegram.org/bot${botToken}/getMe`,
		{ method: 'GET' },
		{ hostSuffixes: ['api.telegram.org'] }
	);
	const parsed = JSON.parse(res.text) as {
		ok: boolean;
		result?: { username?: string };
		description?: string;
	};
	if (!parsed.ok) throw new Error(parsed.description ?? `HTTP ${res.status}`);
	return parsed.result?.username ?? 'bot';
}
