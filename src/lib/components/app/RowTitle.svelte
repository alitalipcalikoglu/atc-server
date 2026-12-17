<script lang="ts">
	// First line of a stacked list row: the record's name (a link when it has a detail page) with
	// its status badges right beside it, wrapping on narrow screens. Secondary text goes below.
	import type { Component, Snippet } from 'svelte';

	let {
		name,
		href,
		external = false,
		icon: Icon,
		testid,
		children
	}: {
		name: string;
		href?: string;
		/** Open the link in a new tab (an external site such as GitHub). */
		external?: boolean;
		icon?: Component<{ class?: string }>;
		testid?: string;
		children?: Snippet;
	} = $props();
</script>

<div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
	{#if href}
		<!-- the pseudo element is the touch area: a taller link would make the row taller than one without -->
		<!-- eslint-disable svelte/no-navigation-without-resolve -- callers pass a resolved href -->
		<a
			{href}
			class="relative flex min-w-0 items-center gap-2 font-medium wrap-anywhere whitespace-normal before:absolute before:inset-x-0 before:-inset-y-2 hover:underline"
			target={external ? '_blank' : undefined}
			rel={external ? 'noopener' : undefined}
			data-testid={testid}
		>
			{#if Icon}<Icon class="size-4 shrink-0" />{/if}{name}
		</a>
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
	{:else}
		<span
			class="flex min-w-0 items-center gap-2 font-medium wrap-anywhere whitespace-normal"
			data-testid={testid}
		>
			{#if Icon}<Icon class="size-4 shrink-0" />{/if}{name}
		</span>
	{/if}
	{#if children}
		{@render children()}
	{/if}
</div>
