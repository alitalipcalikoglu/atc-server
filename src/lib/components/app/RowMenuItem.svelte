<script lang="ts">
	// One entry of a `RowMenu`: a link with `href`, an action with `onselect`.
	import type { Component } from 'svelte';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';

	let {
		icon: Icon,
		label,
		href,
		download,
		onselect,
		danger = false,
		disabled = false
	}: {
		icon?: Component;
		label: string;
		/** A resolved address. */
		href?: string;
		/** File name: the link downloads instead of navigating. */
		download?: string;
		onselect?: () => void;
		/** Deletes something: red, and set apart by a line from the entries above it. */
		danger?: boolean;
		disabled?: boolean;
	} = $props();
</script>

{#if danger}<DropdownMenu.Separator class="first:hidden" />{/if}
{#if href}
	<DropdownMenu.Item class="tap whitespace-nowrap" {disabled}>
		{#snippet child({ props })}
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- callers pass a resolved href -->
			<a {...props} {href} {download} data-sveltekit-reload={download ? true : undefined}>
				{#if Icon}<Icon />{/if}{label}
			</a>
		{/snippet}
	</DropdownMenu.Item>
{:else}
	<DropdownMenu.Item
		class="tap whitespace-nowrap"
		variant={danger ? 'destructive' : 'default'}
		{disabled}
		onSelect={onselect}
	>
		{#if Icon}<Icon />{/if}{label}
	</DropdownMenu.Item>
{/if}
