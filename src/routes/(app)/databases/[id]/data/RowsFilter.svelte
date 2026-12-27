<script lang="ts">
	// The filter above the rows. It lives in the address, so the page can be shared and reloaded.
	import { goto } from '$app/navigation';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { FILTER_OPS, type FilterOp, type RowsQuery } from '#lib/db-data.js';
	import { dataSearch } from '#lib/db-data-form.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { Store } from './store.js';

	let {
		store,
		object,
		query,
		columns
	}: { store: Store; object: string; query: RowsQuery; columns: readonly string[] } = $props();

	const ops: Record<FilterOp, () => string> = {
		contains: m.db_data_op_contains,
		eq: m.db_data_op_eq,
		null: m.db_data_op_null,
		notnull: m.db_data_op_notnull
	};
	// writable: they follow the address until something else is chosen
	let column = $derived(query.filter?.column ?? columns[0] ?? '');
	let op = $derived<string>(query.filter?.op ?? 'contains');
	let value = $derived(query.filter?.value ?? '');
	let match = $derived(query.match ?? '');

	const valued = $derived(op === 'contains' || op === 'eq');
	const active = $derived(query.filter !== undefined || query.match !== undefined);
	const apply = (e: SubmitEvent): void => {
		e.preventDefault();
		const chosen = FILTER_OPS.find((o) => o === op) ?? 'contains';
		void goto(
			dataSearch(
				{ object },
				store === 'sql'
					? {
							sort: query.sort,
							...(valued && !value ? {} : { filter: { column, op: chosen, value } })
						}
					: { sort: query.sort, match }
			),
			{ reset: false }
		);
	};
</script>

<form class="flex min-w-0 flex-wrap items-end gap-2" onsubmit={apply} data-testid="data-filter">
	{#if store === 'sql'}
		<div class="w-full sm:w-44">
			<SelectField
				id="data-column"
				label={m.db_data_filter_column()}
				options={columns.map((c) => ({ value: c, label: c }))}
				bind:value={column}
			/>
		</div>
		<div class="w-full sm:w-36">
			<SelectField
				id="data-op"
				label={m.db_data_filter_op()}
				options={FILTER_OPS.map((o) => ({ value: o, label: ops[o]() }))}
				bind:value={op}
			/>
		</div>
		{#if valued}
			<div class="min-w-0 flex-1 sm:max-w-xs">
				<TextField
					id="data-value"
					name="value"
					label={m.db_data_filter_value()}
					autocomplete="off"
					bind:value
				/>
			</div>
		{/if}
	{:else}
		<div class="min-w-0 flex-1 sm:max-w-md">
			<TextField
				id="data-match"
				name="match"
				label={store === 'documents' ? m.db_data_match_document() : m.db_data_match_keys()}
				placeholder={store === 'documents' ? '{"status": "active"}' : '*'}
				autocomplete="off"
				bind:value={match}
			/>
		</div>
	{/if}
	<Button type="submit" variant="secondary" class="tap">{m.db_data_filter_apply()}</Button>
	{#if active}
		<Button variant="ghost" class="tap" href={dataSearch({ object }, { sort: query.sort })}>
			{m.db_data_filter_clear()}
		</Button>
	{/if}
</form>
