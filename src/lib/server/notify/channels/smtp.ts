import * as messages from '#lib/paraglide/messages.js';
import { DEFAULT_SMTP_PORT } from '#lib/notifications.js';
import { connect, type Socket } from 'node:net';
import { checkTarget, UnsafeTargetError } from '#lib/server/platform/safe-fetch.js';
import { mailHtml, plainText, subject } from '#lib/server/notify/render.js';
import { say } from '#lib/server/notify/text.js';
import type { ChannelAdapter, ChannelConfigs } from './types.js';

type MailError = Error & { code?: string; responseCode?: number; permanent?: boolean };

/**
 * How the connection is encrypted. Direct TLS on "secure" or port 465; otherwise STARTTLS is
 * required on every port (25 too). Only a channel without a login may opt out ("allow
 * unencrypted"): then STARTTLS is still used when the server offers it, and plain text otherwise. A
 * login never goes over plain text. The certificate is always verified against the host name.
 */
export function tlsOptions(config: ChannelConfigs['smtp']): {
	secure: boolean;
	requireTLS: boolean;
	tls: { servername: string; rejectUnauthorized: true; minVersion: 'TLSv1.2' };
} {
	const secure = config.secure || config.port === 465;
	const plainAllowed = config.allowPlaintext && !config.user;
	return {
		secure,
		requireTLS: !secure && !plainAllowed,
		tls: { servername: config.host, rejectUnauthorized: true, minVersion: 'TLSv1.2' }
	};
}

const CONNECT_MS = 15_000;

/**
 * The connection to the mail server, made here so it can be closed: `signal` ends it at any moment,
 * also in the middle of a message (TLS runs on top of this socket).
 */
function openSocket(host: string, port: number, signal?: AbortSignal): Promise<Socket> {
	return new Promise((done, fail) => {
		const stopped = () => socket.destroy(new Error('the send was stopped'));
		const socket = connect({ host, port });
		const late = setTimeout(() => {
			const e: MailError = new Error(`${host}:${port} did not answer`);
			e.code = 'ETIMEDOUT';
			socket.destroy(e);
		}, CONNECT_MS);
		socket.once('connect', () => {
			clearTimeout(late);
			socket.removeListener('error', fail);
			done(socket);
		});
		socket.once('error', fail);
		socket.once('close', () => {
			clearTimeout(late);
			signal?.removeEventListener('abort', stopped);
		});
		if (signal?.aborted) stopped();
		else signal?.addEventListener('abort', stopped, { once: true });
	});
}

export async function transportFor(config: ChannelConfigs['smtp'], signal?: AbortSignal) {
	// Resolve and check the host first; connect to the checked address while TLS still verifies the name.
	const { addresses } = await checkTarget(
		`https://${config.host}:${config.port}/`,
		{ allowPrivate: config.allowPrivate },
		undefined,
		{ signal }
	);
	// loaded at the first mail, not with the panel (webpush.ts)
	const { default: nodemailer } = await import('nodemailer');
	return nodemailer.createTransport({
		host: addresses[0],
		port: config.port,
		...tlsOptions(config),
		auth: config.user ? { user: config.user, pass: config.password } : undefined,
		name: 'atc-server',
		getSocket: (_options, callback) => {
			openSocket(addresses[0], config.port, signal).then(
				(connection) => callback(null, { connection }),
				(e: Error) => callback(e)
			);
		},
		connectionTimeout: CONNECT_MS,
		greetingTimeout: 15_000,
		socketTimeout: 30_000
	});
}

const recipients = (list: string): string[] =>
	list
		.split(/[,;\s]+/)
		.map((s) => s.trim())
		.filter((s) => s !== '');

export const smtp: ChannelAdapter<'smtp'> = {
	fromForm: (field) => ({
		host: field('host').trim(),
		port: field('port').trim() === '' ? DEFAULT_SMTP_PORT : Number(field('port').trim()),
		secure: field('secure') === 'true',
		user: field('user').trim(),
		password: field('password'),
		from: field('from').trim(),
		to: recipients(field('to')).join(', '),
		allowPlaintext: field('allowPlaintext') === 'true',
		allowPrivate: field('allowPrivate') === 'true'
	}),
	check: (cfg): Record<string, string> => ({
		...(recipients(String(cfg.to)).length > 10 ? { to: messages.notif_error_recipients() } : {}),
		// a login never goes over plain text
		...(cfg.allowPlaintext === true && typeof cfg.user === 'string' && cfg.user !== ''
			? { user: messages.notif_error_plaintext_login() }
			: {})
	}),
	async send(config, m, ctx) {
		try {
			const t = await transportFor(config, ctx.signal);
			const info = await t.sendMail({
				// the same Message-ID on every retry of this delivery: mail clients show it once
				...(ctx.deliveryId
					? { messageId: `<${ctx.deliveryId}@${config.from.split('@')[1] ?? 'atc-server'}>` }
					: {}),
				from: `"${ctx.appName}" <${config.from}>`,
				to: config.to,
				subject: subject(m, ctx),
				text: plainText(m, ctx),
				html: mailHtml(m, ctx),
				headers: {
					'X-ATC-Event': m.kind,
					'X-ATC-Severity': m.severity,
					'Auto-Submitted': 'auto-generated',
					...(ctx.deliveryId ? { 'X-ATC-Delivery': ctx.deliveryId } : {})
				}
			});
			t.close();
			if (info.rejected.length)
				return {
					ok: false,
					error: say('rejected', { list: info.rejected.map(String).join(', ') }),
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
