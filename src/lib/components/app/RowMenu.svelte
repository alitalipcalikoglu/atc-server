<script lang="ts">
	// The "⋯" menu of a record; its entries are `RowMenuItem`s.
	import type { Snippet } from 'svelte';
	import EllipsisIcon from '@lucide/svelte/icons/ellipsis';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';

	let {
		label,
		disabled = false,
		variant = 'outline',
		children
	}: {
		/** Accessible name; says which record the menu belongs to. */
		label: string;
		disabled?: boolean;
		/** `secondary` matches the icon buttons of a page header. */
		variant?: 'outline' | 'secondary';
		children: Snippet;
	} = $props();
</script>

<DropdownMenu.Root>
	<DropdownMenu.Trigger {disabled}>
		{#snippet child({ props })}
			<Button {...props} {variant} size="icon" class="tap" aria-label={label}>
				<EllipsisIcon />
			</Button>
		{/snippet}
	</DropdownMenu.Trigger>
	<DropdownMenu.Content align="end" class="w-auto min-w-44">
		{@render children()}
	</DropdownMenu.Content>
</DropdownMenu.Root>
