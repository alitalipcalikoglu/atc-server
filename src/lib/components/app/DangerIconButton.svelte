<script lang="ts">
	import { showsActions } from '#lib/may-change.js';
	import type { Snippet } from 'svelte';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import { Button } from '#lib/components/ui/button/index.js';

	// Row-level destructive action as an icon (danger-outline): the label is the accessible name and
	// the tooltip; a disabled button explains why through `reason`. The confirm lives in the caller.
	let {
		label,
		onclick,
		disabled = false,
		reason,
		icon
	}: {
		label: string;
		onclick: () => void;
		disabled?: boolean;
		/** Tooltip while disabled, e.g. "in use". */
		reason?: string;
		/** Defaults to the trash icon. */
		icon?: Snippet;
	} = $props();
</script>

{#if showsActions()}
	<Button
		type="button"
		variant="outline"
		size="icon"
		class="danger-outline tap border-destructive/50 text-destructive hover:text-destructive"
		{disabled}
		aria-label={label}
		title={disabled && reason ? reason : label}
		{onclick}
	>
		{#if icon}{@render icon()}{:else}<Trash2Icon />{/if}
	</Button>
{/if}
