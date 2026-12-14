import nodemailer from 'nodemailer';
import { checkTarget, UnsafeTargetError } from '#lib/server/notify/safe-fetch.js';
import { mailHtml, plainText, subject } from '#lib/server/notify/render.js';
import type { ChannelAdapter, ChannelConfigs } from './types.js';

type MailError = Error & { code?: string; responseCode?: number; permanent?: boolean };

export async function transportFor(config: ChannelConfigs['smtp']) {
	// Resolve and check the host first; connect to the checked address while TLS still verifies the name.
	const { addresses } = await checkTarget(`https://${config.host}:${config.port}/`, {
		allowPrivate: config.allowPrivate
	});
	return nodemailer.createTransport({
		host: addresses[0],
		port: config.port,
		secure: config.secure || config.port === 465,
		requireTLS: !config.secure && config.port !== 25,
		auth: config.user ? { user: config.user, pass: config.password } : undefined,
		tls: { servername: config.host },
		name: 'atc-server',
		connectionTimeout: 15_000,
		greetingTimeout: 15_000,
		socketTimeout: 30_000
	});
}

export const smtp: ChannelAdapter<'smtp'> = {
	async send(config, m, ctx) {
		try {
			const t = await transportFor(config);
			const info = await t.sendMail({
				from: `"${ctx.appName}" <${config.from}>`,
				to: config.to,
				subject: subject(m, ctx),
				text: plainText(m, ctx),
				html: mailHtml(m, ctx),
				headers: {
					'X-ATC-Event': m.kind,
					'X-ATC-Severity': m.severity,
					'Auto-Submitted': 'auto-generated'
				}
			});
			t.close();
			if (info.rejected.length)
				return {
					ok: false,
					error: `rejected: ${info.rejected.map(String).join(', ')}`,
					permanent: true
				};
			return { ok: true, detail: info.messageId };
		} catch (e) {
			const err = e as MailError;
			const permanent =
				e instanceof UnsafeTargetError ||
				err.code === 'EAUTH' ||
				err.code === 'ENOAUTH' ||
				err.permanent === true;
			return {
				ok: false,
				error: `${err.code ?? err.name}: ${err.message}`.slice(0, 300),
				permanent
			};
		}
	}
};

/** "Test connection": DNS, TCP, TLS and login, without sending. */
export async function verifySmtp(config: ChannelConfigs['smtp']): Promise<void> {
	const t = await transportFor(config);
	try {
		await t.verify();
	} finally {
		t.close();
	}
}
