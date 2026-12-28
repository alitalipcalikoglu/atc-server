<script lang="ts">
	// How a table is made: its columns and indexes.
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import type { DataColumn, DataIndex, Structure } from '#lib/db-data.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { Store } from './store.js';

	let { store, structure }: { store: Store; structure: Structure } = $props();
	const documents = $derived(store === 'documents');
</script>

{#snippet columnCell(c: DataColumn)}
	<div class="flex flex-wrap items-center gap-2">
		<span class="font-medium wrap-anywhere">{c.name}</span>
		{#if c.key}<StatusBadge tone="info" text={m.db_data_key()} />{/if}
	</div>
{/snippet}
{#snippet indexCell(i: DataIndex)}
	<div class="flex flex-wrap items-center gap-2">
		<span class="font-medium wrap-anywhere">{i.name}</span>
		{#if i.unique}<StatusBadge tone="muted" text={m.db_data_unique()} />{/if}
	</div>
{/snippet}

<SectionCard
	title={documents ? m.db_data_fields() : m.db_data_columns()}
	description={documents ? m.db_data_fields_desc() : m.db_data_columns_desc()}
>
	{#snippet tools()}<RefreshButton scope="database" />{/snippet}
	<RecordTable
		label={documents ? m.db_data_fields() : m.db_data_columns()}
		testid="data-columns"
		items={structure.columns}
		rowKey={(c: DataColumn) => c.name}
		empty={{ title: m.db_data_records_empty(), description: m.db_data_records_empty_desc() }}
		columns={[
			{ label: m.db_data_col_name(), main: true, cell: columnCell },
			{ label: m.db_data_col_type(), mono: true, wrap: true, text: (c: DataColumn) => c.type },
			{
				label: m.db_data_col_nullable(),
				hideBelow: 'sm',
				text: (c: DataColumn) => (c.nullable ? m.db_data_yes() : m.db_data_no())
			},
			...(documents
				? []
				: [
						{
							label: m.db_data_col_default(),
							hideBelow: 'md' as const,
							mono: true,
							wrap: true,
							text: (c: DataColumn) => c.default
						}
					])
		]}
	/>
</SectionCard>
<SectionCard title={m.db_data_indexes()} description={m.db_data_indexes_desc()}>
	{#snippet tools()}<RefreshButton scope="database" />{/snippet}
	<RecordTable
		label={m.db_data_indexes()}
		testid="data-indexes"
		items={structure.indexes}
		rowKey={(i: DataIndex) => i.name}
		empty={{ title: m.db_data_indexes_empty() }}
		columns={[
			{ label: m.db_data_col_name(), main: true, cell: indexCell },
			{
				label: m.db_data_col_definition(),
				mono: true,
				wrap: true,
				text: (i: DataIndex) => i.definition
			}
		]}
	/>
</SectionCard>
