<script lang="ts" generics="T">
	// The one table of the panel: every list of records is drawn here, so row height, paddings,
	// hidden phone columns and the actions column are the same on all pages.
	import type { Snippet } from 'svelte';
	import * as Table from '#lib/components/ui/table/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import SortHead from '#lib/components/app/SortHead.svelte';
	import { matchesQuery } from '#lib/filter.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { EmptyInfo, HideBelow, RecordColumn } from '#lib/record-table.js';

	let {
		label,
		testid,
		items,
		rowKey,
		columns,
		row,
		actions,
		empty,
		query = '',
		match,
		headless = false
	}: {
		/** Accessible name of the table. */
		label: string;
		testid?: string;
		items: readonly T[];
		rowKey: (row: T) => string | number;
		columns: readonly RecordColumn<T>[];
		/** `data-*` attributes of a row. */
		row?: (row: T) => Record<`data-${string}`, unknown>;
		/** Buttons or the `RowMenu` at the end of a row. */
		actions?: Snippet<[T]>;
		/** Shown instead of the table when there are no records. */
		empty?: EmptyInfo;
		/** Text of the page's `SearchField`; a row stays when one of its `match` values contains it. */
		query?: string;
		match?: (row: T) => readonly (string | number | null | undefined)[];
		/** Leave the header out (a short list in a dialog). */
		headless?: boolean;
	} = $props();

	const visible = $derived(match ? items.filter((i) => matchesQuery(query, ...match(i))) : items);

	const hidden: Record<HideBelow, string> = {
		sm: 'max-sm:hidden',
		md: 'max-md:hidden',
		lg: 'max-lg:hidden',
		'2xl': 'max-2xl:hidden'
	};
	const headClass = (c: RecordColumn<T>) => [
		c.hideBelow && hidden[c.hideBelow],
		c.right && 'text-right',
		c.wide && 'min-w-64 max-w-sm'
	];
</script>

{#if items.length === 0 && empty}
	<EmptyState {...empty} />
{:else if visible.length === 0 && items.length > 0}
	<EmptyState title={m.filter_empty_title()} description={m.filter_empty_desc()} />
{:else}
	<Table.Root aria-label={label} data-testid={testid}>
		{#if !headless}
			<Table.Header>
				<Table.Row>
					{#each columns as c (c.label)}
						{#if c.sort}
							<SortHead label={c.label} {...c.sort} class={headClass(c)} />
						{:else}
							<Table.Head class={headClass(c)}>
								{#if c.head}{@render c.head()}{:else}{c.label}{/if}
							</Table.Head>
						{/if}
					{/each}
					{#if actions}
						<Table.Head class="text-right">
							<span class="sr-only">{m.table_actions()}</span>
						</Table.Head>
					{/if}
				</Table.Row>
			</Table.Header>
		{/if}
		<Table.Body>
			{#each visible as item (rowKey(item))}
				<Table.Row {...row?.(item)}>
					{#each columns as c (c.label)}
						<Table.Cell
							class={[
								...headClass(c),
								(c.right || c.sort) && 'tabular-nums',
								// never narrower than a name with its badge: the table scrolls instead
								// (on a phone too: below this a name breaks letter by letter)
								c.main && 'w-full max-w-0 min-w-28 pr-4 sm:min-w-56',
								c.wrap && 'whitespace-normal',
								// a wide cell breaks between words; a part that must break anywhere (an address) says so itself
								c.wrap && (c.main || c.wide ? 'break-words' : 'break-all'),
								c.truncate && 'max-w-xs truncate',
								c.mono && 'font-mono',
								c.muted && 'text-muted-foreground'
							]}
							title={c.title?.(item)}
						>
							{#if c.main}
								<div class="flex min-w-0 flex-col gap-1.5">{@render content(c, item)}</div>
							{:else}
								{@render content(c, item)}
							{/if}
						</Table.Cell>
					{/each}
					{#if actions}
						<Table.Cell class="text-right whitespace-nowrap">
							<div class="flex items-center justify-end gap-1">{@render actions(item)}</div>
						</Table.Cell>
					{/if}
				</Table.Row>
			{/each}
		</Table.Body>
	</Table.Root>
{/if}

{#snippet content(c: RecordColumn<T>, item: T)}
	{#if c.cell}{@render c.cell(item)}{:else}{c.text?.(item) ?? ''}{/if}
{/snippet}
