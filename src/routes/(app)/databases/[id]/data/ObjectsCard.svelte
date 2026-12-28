<script lang="ts">
	// The tables, collections or keyspaces of the database.
	import TableIcon from '@lucide/svelte/icons/table-2';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { addressQuery } from '#lib/address-query.js';
	import { dataSearch } from '#lib/db-data-form.js';
	import type { DataObject } from '#lib/db-data.js';
	import { formatBytes, formatNumber } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';

	let { title, objects }: { title: string; objects: readonly DataObject[] } = $props();
	let search = $state(addressQuery());
	const kinds: Record<DataObject['kind'], () => string> = {
		table: m.db_data_kind_table,
		view: m.db_data_kind_view,
		collection: m.db_data_kind_collection,
		keyspace: m.db_data_kind_keyspace
	};
</script>

{#snippet nameCell(o: DataObject)}
	<a
		class="tap inline-flex items-center font-medium wrap-anywhere hover:underline"
		href={dataSearch({ object: o.id })}
	>
		{o.name}
	</a>
{/snippet}

<SectionCard {title} description={m.db_data_objects_desc()}>
	{#snippet tools()}
		{#if objects.length > 10}
			<SearchField id="data-search" bind:value={search} label={m.db_data_search()} />
		{/if}
		<RefreshButton scope="database" />
	{/snippet}
	<RecordTable
		label={title}
		testid="data-objects"
		items={objects}
		rowKey={(o: DataObject) => o.id}
		query={search}
		match={(o: DataObject) => [o.name]}
		empty={{
			icon: TableIcon,
			title: m.db_data_objects_empty(),
			description: m.db_data_objects_empty_desc()
		}}
		columns={[
			{ label: m.db_data_col_name(), main: true, cell: nameCell },
			{ label: m.db_data_col_kind(), hideBelow: 'sm', text: (o: DataObject) => kinds[o.kind]() },
			{
				label: m.db_data_col_rows(),
				right: true,
				text: (o: DataObject) => (o.rows === null ? '' : formatNumber(o.rows))
			},
			{
				label: m.db_data_col_size(),
				right: true,
				hideBelow: 'sm',
				text: (o: DataObject) => (o.size === null ? '' : formatBytes(o.size))
			}
		]}
	/>
</SectionCard>
