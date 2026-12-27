<script lang="ts">
	// The rows of one table, collection or keyspace, a page at a time.
	import DownloadIcon from '@lucide/svelte/icons/download';
	import SquarePenIcon from '@lucide/svelte/icons/square-pen';
	import { resolve } from '$app/paths';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import DangerIconButton from '#lib/components/app/DangerIconButton.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import ListPagination from '#lib/components/app/ListPagination.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import RowIconButton from '#lib/components/app/RowIconButton.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { act } from '#lib/action-url.js';
	import {
		CELL_CHARS,
		COUNT_MAX,
		type DataRow,
		type ExportFormat,
		ROWS_PAGE,
		type RowsPage,
		type RowsQuery
	} from '#lib/db-data.js';
	import { dataSearch } from '#lib/db-data-form.js';
	import { formatNumber } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import { toast } from '#lib/toast.js';
	import RowDialog from './RowDialog.svelte';
	import RowsFilter from './RowsFilter.svelte';
	import type { Store } from './store.js';

	let {
		databaseId,
		store,
		object,
		page,
		query
	}: {
		databaseId: string;
		store: Store;
		object: string;
		page: RowsPage;
		query: RowsQuery;
	} = $props();

	/** The row whose window is open; `key: null` is a new one. */
	let opened = $state<{ key: string | null } | null>(null);
	let removing = $state<DataRow | null>(null);

	const title = $derived(store === 'keys' ? `db${object}` : object.replace(/^public\./, ''));
	const nameOf = (r: DataRow): string => (r.cells[0] ?? 'NULL').slice(0, 60);
	const short = (value: string): string =>
		value.length > CELL_CHARS ? `${value.slice(0, CELL_CHARS)}…` : value;
	const readOnly = $derived(page.rows.length > 0 && page.rows.every((r) => r.key === null));
	const total = $derived(Math.min(page.total ?? 0, COUNT_MAX));
	const sortable = (column: string): boolean =>
		store === 'sql' || (store === 'documents' && column === '_id');
	const columns = $derived(
		page.columns.map((label, i) => {
			const active = query.sort?.column === label;
			const order = active && query.sort?.order === 'desc' ? ('desc' as const) : ('asc' as const);
			return {
				label,
				truncate: true,
				text: (r: DataRow) => (r.cells[i] === null ? 'NULL' : short(r.cells[i])),
				absent: (r: DataRow) => r.cells[i] === null,
				...(sortable(label)
					? {
							sort: {
								active,
								order,
								href: dataSearch(
									{ object },
									{
										...query,
										page: 1,
										sort: { column: label, order: active && order === 'asc' ? 'desc' : 'asc' }
									}
								)
							}
						}
					: {})
			};
		})
	);
	const formats: { format: ExportFormat; label: () => string }[] = [
		{ format: 'csv', label: m.db_data_export_csv },
		{ format: 'json', label: m.db_data_export_json }
	];
	const exportHref = (format: ExportFormat): string =>
		`${resolve('/api/databases/[id]/export', { id: databaseId })}${dataSearch({ object }, query)}&format=${format}`;
</script>

<SectionCard {title} description={m.db_data_records_desc()} layout="stack">
	{#snippet tools()}
		<RefreshButton scope="database" />
		{#if !readOnly}
			<AddButton
				label={m.db_data_add()}
				testid="data-add"
				onclick={() => (opened = { key: null })}
			/>
		{/if}
		{#if store !== 'keys'}
			<RowMenu label={m.db_data_export()}>
				{#each formats.filter((f) => store === 'sql' || f.format === 'json') as f (f.format)}
					<RowMenuItem
						icon={DownloadIcon}
						label={f.label()}
						href={exportHref(f.format)}
						download={`${title}.${f.format === 'csv' ? 'csv' : 'jsonl'}`}
					/>
				{/each}
			</RowMenu>
		{/if}
	{/snippet}
	<RowsFilter {store} {object} {query} columns={page.columns} />
	{#if readOnly}<Muted>{m.db_data_no_key()}</Muted>{/if}
	<RecordTable
		label={title}
		testid="data-rows"
		items={page.rows}
		rowKey={(r: DataRow) => r.key ?? page.rows.indexOf(r)}
		pageSize={Infinity}
		empty={{ title: m.db_data_records_empty(), description: m.db_data_records_empty_desc() }}
		{columns}
		actions={readOnly ? undefined : rowActions}
	/>
	{#if page.total !== null}
		<Muted data-testid="data-total">
			{page.total > COUNT_MAX
				? m.db_data_counted_more({ count: formatNumber(COUNT_MAX) })
				: m.db_data_counted({ count: formatNumber(page.total) })}
		</Muted>
		<ListPagination
			page={query.page}
			pages={Math.ceil(total / ROWS_PAGE)}
			{total}
			href={(p: number) => dataSearch({ object }, { ...query, page: p })}
		/>
	{:else if page.next}
		<div>
			<Button
				variant="secondary"
				class="tap"
				href={dataSearch({ object }, { ...query, cursor: page.next })}
			>
				{m.db_data_next_keys()}
			</Button>
		</div>
	{/if}
</SectionCard>

{#snippet rowActions(r: DataRow)}
	{#if r.key !== null}
		<RowIconButton
			icon={SquarePenIcon}
			label={m.db_data_edit({ name: nameOf(r) })}
			onclick={() => (opened = { key: r.key })}
		/>
		<DangerIconButton
			label={m.db_data_remove({ name: nameOf(r) })}
			onclick={() => (removing = r)}
		/>
	{/if}
{/snippet}

{#if opened}
	<RowDialog
		bind:open={() => opened !== null, (open) => (opened = open ? opened : null)}
		{databaseId}
		{object}
		table={title}
		rowKey={opened.key}
	/>
{/if}
{#if removing?.key}
	<FormDialog
		bind:open={() => removing !== null, (open) => (removing = open ? removing : null)}
		danger
		title={m.db_data_remove_title()}
		description={m.db_data_remove_desc({ table: title, name: nameOf(removing) })}
		action={act('dataRemove')}
		fields={{ object, key: removing.key }}
		submitLabel={m.db_data_remove_submit()}
		onsuccess={() => toast.success(m.db_data_removed())}
	/>
{/if}
