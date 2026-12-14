import type { Component } from 'svelte';
import BellRingIcon from '@lucide/svelte/icons/bell-ring';
import MailIcon from '@lucide/svelte/icons/mail';
import RadioIcon from '@lucide/svelte/icons/radio';
import SendIcon from '@lucide/svelte/icons/send';
import WebhookIcon from '@lucide/svelte/icons/webhook';
import type { ChannelKind } from '#lib/shared/notify.js';

export const channelKindIcons: Record<ChannelKind, Component<{ class?: string }>> = {
	smtp: MailIcon,
	telegram: SendIcon,
	webhook: WebhookIcon,
	ntfy: RadioIcon,
	webpush: BellRingIcon
};
