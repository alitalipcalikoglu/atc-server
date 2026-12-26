import { fake } from '#lib/server/fake.js';
import { getRules } from '#lib/server/notify/events.js';
import { hostname } from 'node:os';
import { config } from '#lib/server/config.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { appName } from '#lib/brand.js';
import { getSetting } from '#lib/server/settings.js';
import type { ChannelRow } from '#lib/server/notify/events.js';
import type { Delivery, Sender } from '#lib/server/notify/outbox.js';
import {
	channelConfigs,
	type ChannelAdapter,
	type ChannelConfigs,
	type ChannelContext,
	type Message,
	type SendResult
} from './types.js';
import type { ChannelKind } from '#lib/shared/notify.js';
import { smtp } from './smtp.js';
import { telegram } from './telegram.js';
import { webhook } from './webhook.js';
import { ntfy } from './ntfy.js';
import { webpushChannel } from './webpush.js';

export { channelConfigs, SECRET_FIELDS, type ChannelConfigs } from './types.js';

export function context(): ChannelContext {
	return {
		appName: appName(getSetting('app_name')),
		panelUrl: config.ORIGIN ?? null,
		hostname: hostname(),
		language: getRules().language
	};
}

export const encryptConfig = (c: unknown) => encryptSecret(JSON.stringify(c));
export function decryptConfig<K extends keyof ChannelConfigs>(
	kind: K,
	enc: string
): ChannelConfigs[K] {
	return channelConfigs[kind].parse(JSON.parse(decryptSecret(enc))) as ChannelConfigs[K];
}

/** One adapter for each kind; a kind without one does not compile. */
const adapters: { [K in ChannelKind]: ChannelAdapter<K> } = {
	smtp,
	telegram,
	webhook,
	ntfy,
	webpush: webpushChannel
};
export const adapterOf = <K extends ChannelKind>(kind: K): ChannelAdapter<K> => adapters[kind];
const deliver = <K extends ChannelKind>(kind: K, enc: string, m: Message, ctx: ChannelContext) =>
	adapterOf(kind).send(decryptConfig(kind, enc), m, ctx);

/** Dispatches by channel kind. Under ATC_E2E_FAKE_STATS=1 nothing leaves the process. */
export async function sendTo(
	kind: keyof ChannelConfigs,
	configEnc: string,
	m: Message,
	context_?: ChannelContext,
	delivery?: Delivery
): Promise<SendResult> {
	if (fake()) {
		fakeSent.push({ kind, title: m.title });
		return m.title.includes('FAIL')
			? { ok: false, error: 'failure' }
			: { ok: true, detail: 'fake' };
	}
	const ctx = {
		...(context_ ?? context()),
		...(delivery ? { deliveryId: delivery.id, signal: delivery.signal } : {})
	};
	return deliver(kind, configEnc, m, ctx);
}

export const fakeSent: { kind: string; title: string }[] = [];
export const sender: Sender = (channel: ChannelRow, m, delivery) =>
	sendTo(channel.kind, channel.configEnc, m, undefined, delivery);
