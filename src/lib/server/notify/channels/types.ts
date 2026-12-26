import { z } from 'zod';
import type { ChannelKind, Message } from '#lib/shared/notify.js';
import type { SendResult } from '#lib/server/notify/outbox.js';

/** Fields of every channel config; `secret: true` fields are write-only in the UI. */
export const channelConfigs = {
	smtp: z.object({
		host: z.string().trim().min(1).max(253),
		port: z.number().int().min(1).max(65535).default(587),
		secure: z.boolean().default(false),
		user: z.string().max(200).default(''),
		password: z.string().max(500).default(''),
		from: z.email().max(200),
		to: z.string().trim().min(3).max(500),
		/** Send without TLS when the server offers none; only without a login (see smtp.ts). */
		allowPlaintext: z.boolean().default(false),
		allowPrivate: z.boolean().default(false)
	}),
	telegram: z.object({
		botToken: z.string().regex(/^\d{6,12}:[A-Za-z0-9_-]{30,60}$/, 'botToken'),
		chatId: z.string().regex(/^-?\d{1,20}$|^@[A-Za-z0-9_]{5,32}$/, 'chatId'),
		silent: z.boolean().default(false)
	}),
	webpush: z.object({}),
	webhook: z.object({
		url: z.url({ protocol: /^https?$/ }).max(2000),
		secret: z.string().max(200).default(''),
		allowHttp: z.boolean().default(false),
		allowPrivate: z.boolean().default(false)
	}),
	ntfy: z.object({
		baseUrl: z
			.url({ protocol: /^https?$/ })
			.max(500)
			.default('https://ntfy.sh'),
		topic: z.string().regex(/^[-_A-Za-z0-9]{1,64}$/, 'topic'),
		token: z.string().max(200).default(''),
		user: z.string().max(100).default(''),
		password: z.string().max(200).default(''),
		allowHttp: z.boolean().default(false),
		allowPrivate: z.boolean().default(false)
	})
} as const satisfies Record<ChannelKind, z.ZodType>;
export type ChannelConfigs = {
	[K in keyof typeof channelConfigs]: z.infer<(typeof channelConfigs)[K]>;
};
export const SECRET_FIELDS: Record<ChannelKind, string[]> = {
	smtp: ['password'],
	telegram: ['botToken'],
	webpush: [],
	webhook: ['secret'],
	ntfy: ['token', 'password', 'topic']
};

export type ChannelContext = {
	appName: string;
	panelUrl: string | null;
	hostname: string;
	/** Language of the words around the event (its own text is written in it already). */
	language: 'tr' | 'en';
	/** The outbox delivery's id, the same on every retry (absent for a one-off test send). */
	deliveryId?: string;
	/** Ends the send: its connection is closed. */
	signal?: AbortSignal;
};
export type ChannelAdapter<K extends keyof ChannelConfigs> = {
	/** The config out of the flat fields of the form, as it was typed; the schema judges it. */
	fromForm(field: (name: string) => string): Record<string, unknown>;
	/** What the schema cannot say about a config, by field. */
	check?(config: Record<string, unknown>): Record<string, string>;
	send(config: ChannelConfigs[K], message: Message, ctx: ChannelContext): Promise<SendResult>;
};
/** What the form asks of a receiver's address: https only. */
export const httpsOnly = (value: unknown): boolean =>
	URL.canParse(String(value)) && new URL(String(value)).protocol === 'https:';
export type { Message, SendResult };
