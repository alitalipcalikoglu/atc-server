<script lang="ts">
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
		testid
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
	} = $props();
</script>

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
	title={label}
	data-testid={testid}
>
	{#if !loading}<Icon />{/if}
</LoadingButton>
