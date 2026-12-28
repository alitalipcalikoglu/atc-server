<script lang="ts">
	import { showsActions } from '#lib/may-change.js';
	// The one icon button of card and list headers: same size, variant and spacing everywhere; the
	// label is the accessible name and the tooltip (a label that opens a dialog ends with "…").
	import type { Component } from 'svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';

	let {
		label,
		icon: Icon,
		href,
		onclick,
		loading = false,
		disabled = false,
		type = 'button',
		form,
		testid,
		external = false,
		look = false,
		title
	}: {
		label: string;
		icon: Component;
		href?: string;
		onclick?: () => void;
		loading?: boolean;
		disabled?: boolean;
		type?: 'button' | 'submit';
		form?: string;
		testid?: string;
		/** `href` opens in a new tab. */
		external?: boolean;
		/** Changes nothing on the server: read-only accounts get it too. */
		look?: boolean;
		/** The tooltip, when it should say more than the label (e.g. the address a link opens). */
		title?: string;
	} = $props();
</script>

{#if href || look || showsActions()}
	<LoadingButton
		variant="secondary"
		size="icon"
		class="tap"
		{href}
		{onclick}
		{loading}
		{disabled}
		{type}
		{form}
		aria-label={label}
		title={title ?? label}
		target={external ? '_blank' : undefined}
		rel={external ? 'noopener noreferrer' : undefined}
		data-testid={testid}
	>
		{#if !loading}<Icon />{/if}
	</LoadingButton>
{/if}
