<script lang="ts">
	import ArrowDownIcon from '@lucide/svelte/icons/arrow-down';
	import ArrowUpIcon from '@lucide/svelte/icons/arrow-up';
	import type { ClassValue } from 'svelte/elements';
	import * as Table from '#lib/components/ui/table/index.js';

	// A sortable column header: the link carries the next sort state in the URL, so the order is
	// shareable; `aria-sort` reflects the current one.
	let {
		label,
		active,
		order,
		href,
		class: className
	}: {
		label: string;
		/** Whether the table is currently sorted by this column. */
		active: boolean;
		order: 'asc' | 'desc';
		href: string;
		class?: ClassValue;
	} = $props();
</script>

<Table.Head
	aria-sort={!active ? 'none' : order === 'asc' ? 'ascending' : 'descending'}
	class={className}
>
	<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- callers pass a resolved or same-page query href -->
	<a class="tap inline-flex items-center gap-1 whitespace-nowrap hover:underline" {href}>
		{label}
		{#if active}
			{#if order === 'asc'}<ArrowUpIcon class="size-3.5" />{:else}<ArrowDownIcon
					class="size-3.5"
				/>{/if}
		{/if}
	</a>
</Table.Head>
