<script lang="ts">
	// What is in the database: its tables, the rows of one of them, how it is made, and a place to
	// run a statement.
	import FilterTabs from '#lib/components/app/FilterTabs.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import type { DatabaseSummary } from '#lib/databases.js';
	import type { DataObject, RowsPage, RowsQuery, Structure } from '#lib/db-data.js';
	import { dataSearch } from '#lib/db-data-form.js';
	import * as m from '#lib/paraglide/messages.js';
	import ObjectsCard from './ObjectsCard.svelte';
	import QueryCard from './QueryCard.svelte';
	import RowsCard from './RowsCard.svelte';
	import StructureCards from './StructureCards.svelte';
	import { storeOf } from './store.js';

	type View = 'records' | 'structure' | 'query';
	let {
		database,
		data
	}: {
		database: DatabaseSummary;
		data: {
			view: View;
			object: string | null;
			query: RowsQuery;
			error: string | null;
			objects: DataObject[] | null;
			rows: RowsPage | null;
			structure: Structure | null;
		};
	} = $props();

	const store = $derived(storeOf(database.engine));
	const listLabel = $derived(
		{
			sql: m.db_data_view_tables,
			documents: m.db_data_view_collections,
			keys: m.db_data_view_keyspaces
		}[store]()
	);
	const list = $derived({ value: 'list' as const, label: listLabel });
	const query = { value: 'query' as const, label: m.db_data_view_query() };
	const views = $derived.by((): { value: View | 'list'; label: string }[] => {
		if (data.object === null) return [list, query];
		const records = { value: 'records' as const, label: m.db_data_view_records() };
		const structure = { value: 'structure' as const, label: m.db_data_view_structure() };
		return store === 'keys' ? [list, records, query] : [list, records, structure, query];
	});
</script>

<FilterTabs
	value={data.object === null && data.view !== 'query' ? 'list' : data.view}
	options={views}
	label={m.db_data_views()}
	href={(view: View | 'list') =>
		view === 'list' ? dataSearch({}) : dataSearch({ view, object: data.object })}
/>
{#if data.error}
	<Notice tone="warn" testid="data-error">
		<span class="break-words whitespace-pre-wrap">{data.error}</span>
	</Notice>
{/if}
{#if data.view === 'query'}
	<QueryCard {database} {store} object={data.object} />
{:else if data.objects}
	<ObjectsCard title={listLabel} objects={data.objects} />
{:else if data.object !== null && data.structure}
	<StructureCards {store} structure={data.structure} />
{:else if data.object !== null && data.rows}
	<RowsCard
		databaseId={database.id}
		{store}
		object={data.object}
		page={data.rows}
		query={data.query}
	/>
{/if}
