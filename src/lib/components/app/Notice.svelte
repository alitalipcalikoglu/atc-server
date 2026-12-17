<script lang="ts">
	// The one message box of a page: something was saved, is going on, or needs attention.
	// An error of a form or a request is a `FormError`.
	import type { Component, Snippet } from 'svelte';
	import CircleCheckIcon from '@lucide/svelte/icons/circle-check';
	import TriangleAlertIcon from '@lucide/svelte/icons/triangle-alert';
	import * as Alert from '#lib/components/ui/alert/index.js';

	let {
		tone = 'info',
		title,
		icon,
		spin = false,
		testid,
		children
	}: {
		tone?: 'info' | 'ok' | 'warn' | 'err';
		title?: string;
		/** Instead of the icon of the tone. */
		icon?: Component<{ class?: string }>;
		/** Turns the icon while something is going on. */
		spin?: boolean;
		testid?: string;
		/** The text under the title. */
		children?: Snippet;
	} = $props();

	const icons = { info: undefined, ok: CircleCheckIcon, warn: TriangleAlertIcon, err: undefined };
	const Icon = $derived(icon ?? icons[tone]);
</script>

<Alert.Root
	role="status"
	variant={tone === 'err' ? 'destructive' : 'default'}
	data-testid={testid}
	class={tone === 'warn'
		? 'border-warning/30 bg-warning/15 text-warning *:data-[slot=alert-description]:text-warning/90'
		: undefined}
>
	{#if Icon}<Icon class={spin ? 'animate-spin motion-reduce:animate-none' : undefined} />{/if}
	{#if title}<Alert.Title>{title}</Alert.Title>{/if}
	{#if children}<Alert.Description>{@render children()}</Alert.Description>{/if}
</Alert.Root>
