import * as msg from '#lib/paraglide/messages.js';
import type { Message } from '#lib/shared/notify.js';

/** Folds messages into one digest when there are many; the newest message leads. */
export function digest(messages: Message[], language: 'tr' | 'en' = 'tr'): Message {
	if (messages.length === 1) return messages[0];
	const top = [...messages].sort((a, b) =>
		a.severity === b.severity
			? 0
			: a.severity === 'critical'
				? -1
				: b.severity === 'critical'
					? 1
					: a.severity === 'warning'
						? -1
						: 1
	)[0];
	return {
		kind: top.kind,
		key: '',
		severity: top.severity,
		state: 'oneshot',
		title: msg.notif_digest_title({ count: messages.length }, { locale: language }),
		body: messages.map((m) => `• ${m.title}`).join('\n'),
		data: {},
		at: messages[messages.length - 1].at,
		digest: messages
	};
}
