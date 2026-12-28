<script lang="ts">
	import { showsActions } from '#lib/may-change.js';
	import type { Component } from 'svelte';
	import { Button } from '#lib/components/ui/button/index.js';

	// A row action as an icon (ghost): the label is the accessible name and the tooltip; a disabled
	// button explains why through `reason`. With `href` it is a link. Destructive: DangerIconButton.
	let {
		label,
		icon: Icon,
		onclick,
		href,
		external = false,
		disabled = false,
		reason,
		title,
		testid
	}: {
		label: string;
		icon: Component<{ class?: string }>;
		onclick?: () => void;
		href?: string;
		/** Opens `href` in a new tab. */
		external?: boolean;
		disabled?: boolean;
		/** Tooltip while disabled, e.g. "in use". */
		reason?: string;
		/** Tooltip when it should say more than the label (a URL). */
		title?: string;
		testid?: string;
	} = $props();
</script>

{#if href}
	<Button
		{href}
		target={external ? '_blank' : undefined}
		rel={external ? 'noopener noreferrer' : undefined}
		variant="ghost"
		size="icon"
		class="tap"
		aria-label={label}
		title={title ?? label}
		data-testid={testid}
	>
		<Icon />
	</Button>
{:else if showsActions()}
	<Button
		type="button"
		variant="ghost"
		size="icon"
		class="tap"
		{disabled}
		aria-label={label}
		title={disabled && reason ? reason : (title ?? label)}
		data-testid={testid}
		{onclick}
	>
		<Icon />
	</Button>
{/if}
