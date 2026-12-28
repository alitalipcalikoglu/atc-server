<script lang="ts" generics="T">
	// The one table of the panel: every list of records is drawn here, so row height, paddings,
	// hidden phone columns and the actions column are the same on all pages. A long list is shown a
	// page at a time (`pageSize`); the search looks through all of it.
	import type { Snippet } from 'svelte';
	import * as Table from '#lib/components/ui/table/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import ListPagination from '#lib/components/app/ListPagination.svelte';
	import { PAGE_SIZE, pageOf, pageWanted } from '#lib/paging.js';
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
		headless = false,
		pageSize = PAGE_SIZE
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
		/**
		 * Rows drawn at once; the rest is a page further. `Infinity` where the list pages itself
		 * (`LoadMore`) or scrolls in a box of its own (the file manager).
		 */
		pageSize?: number;
	} = $props();

	const visible = $derived(match ? items.filter((i) => matchesQuery(query, ...match(i))) : items);
	let chosen = $state({ page: 1, query: '' });
	const paged = $derived(pageOf(visible, pageWanted(chosen, query), pageSize));

	const hidden: Record<HideBelow, string> = {
		sm: 'max-sm:hidden',
		md: 'max-md:hidden',
		lg: 'max-lg:hidden',
		'2xl': 'max-2xl:hidden'
	};
	/**
	 * The main column leaves the others a share of a wide table. It took all of the free width
	 * before: a second column stood at the far edge, as narrow as its title, its values broken.
	 */
	const mainWidth = $derived(
		['@2xl:w-3/4', '@2xl:w-3/5', '@2xl:w-1/2'][columns.length - 1] ?? '@2xl:w-2/5'
	);
	const hasMain = $derived(columns.some((c) => c.main));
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
	<div class="@container flex min-w-0 flex-col gap-3">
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
				{#each paged.rows as item (rowKey(item))}
					<Table.Row {...row?.(item)}>
						{#each columns as c (c.label)}
							<Table.Cell
								class={[
									...headClass(c),
									(c.right || c.sort) && 'tabular-nums',
									// never narrower than a name with its badge: the table scrolls instead
									// (on a phone too: below this a name breaks letter by letter)
									c.main && ['w-full max-w-0 min-w-28 pr-4 sm:min-w-56', mainWidth],
									c.wrap && 'whitespace-normal',
									// a wide cell breaks between words; a part that must break anywhere (an address) says so itself
									c.wrap && (c.main || c.wide ? 'break-words' : 'wrap-anywhere'),
									c.truncate && 'max-w-xs truncate',
									c.mono && 'font-mono',
									c.muted && 'text-muted-foreground'
								]}
								title={c.title?.(item)}
							>
								{#if c.main}
									<div class="flex min-w-0 flex-col gap-1.5 whitespace-normal">
										{@render content(c, item)}
									</div>
								{:else if c.wrap && !c.wide && hasMain}
									<!-- a long value beside a main column: as wide as it is up to this, then in lines -->
									<div
										class="w-max max-w-40 wrap-anywhere @2xl:max-w-64 @4xl:max-w-sm @6xl:max-w-lg"
									>
										{@render content(c, item)}
									</div>
								{:else}
									{@render content(c, item)}
								{/if}
							</Table.Cell>
						{/each}
						{#if actions}
							<Table.Cell class="w-px text-right whitespace-nowrap">
								<div class="flex items-center justify-end gap-1">{@render actions(item)}</div>
							</Table.Cell>
						{/if}
					</Table.Row>
				{/each}
			</Table.Body>
		</Table.Root>
		<ListPagination
			page={paged.page}
			pages={paged.pages}
			total={paged.total}
			onpage={(page: number) => (chosen = { page, query })}
		/>
	</div>
{/if}

{#snippet content(c: RecordColumn<T>, item: T)}
	{#if c.cell}{@render c.cell(item)}{:else if c.absent?.(item)}<span
			class="text-muted-foreground italic"
		>
			{c.text?.(item)}
		</span>{:else}{c.text?.(item) ?? ''}{/if}
{/snippet}
