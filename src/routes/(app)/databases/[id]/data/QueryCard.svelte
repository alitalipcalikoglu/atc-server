<script lang="ts">
	// One statement, run by the database itself. Without leave to change data the server is told to
	// refuse a change too.
	import { enhance } from '$app/forms';
	import PlayIcon from '@lucide/svelte/icons/play';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SwitchField from '#lib/components/app/SwitchField.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import { act } from '#lib/action-url.js';
	import type { DatabaseSummary } from '#lib/databases.js';
	import { type Cell, QUERY_CHARS, QUERY_ROWS, type QueryResult } from '#lib/db-data.js';
	import { FormSubmit } from '#lib/form-submit.svelte.js';
	import { formatNumber } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { Store } from './store.js';

	let {
		database,
		store,
		object
	}: { database: DatabaseSummary; store: Store; object: string | null } = $props();

	const words = {
		sql: { label: m.db_data_query_sql, example: 'select * from orders limit 20' },
		documents: {
			label: m.db_data_query_document,
			example: '{"find": "orders", "filter": {"status": "new"}, "limit": 20}'
		},
		keys: { label: m.db_data_query_command, example: 'HGETALL session:42' }
	};
	let text = $state('');
	let write = $state(false);
	let result = $state.raw<QueryResult | null>(null);
	let form = $state<HTMLFormElement>();
	const send = new FormSubmit({
		onok: (data) => (result = data.result as QueryResult),
		onerror: () => (result = null),
		refresh: 'never'
	});
	const ran = $derived.by(() => {
		if (!result) return '';
		const ms = formatNumber(result.ms);
		if (result.changed !== null)
			return m.db_data_result_changed({ rows: formatNumber(result.changed), ms });
		return result.columns.length || result.rows.length
			? m.db_data_result_rows({ rows: formatNumber(result.rows.length), ms })
			: m.db_data_result_done({ ms });
	});
	/** Two columns of an answer may have the same name. */
	const columns = $derived(
		(result?.columns ?? []).map((name, i, all) => ({
			label: all.indexOf(name) === i ? name : `${name} (${i + 1})`,
			truncate: true,
			title: (r: { cells: Cell[] }) => r.cells[i] ?? '',
			text: (r: { cells: Cell[] }) => r.cells[i] ?? 'NULL',
			absent: (r: { cells: Cell[] }) => r.cells[i] === null
		}))
	);
</script>

<SectionCard
	title={m.db_data_view_query()}
	description={m.db_data_query_desc({ rows: formatNumber(QUERY_ROWS) })}
>
	<form
		method="POST"
		action={act('dataQuery')}
		class="flex min-w-0 flex-col gap-4"
		bind:this={form}
		use:enhance={send.enhance}
	>
		{#if object !== null}<input type="hidden" name="object" value={object} />{/if}
		<TextareaField
			id="data-query"
			name="query"
			label={words[store].label()}
			help={m.db_data_query_example({ example: words[store].example })}
			rows={6}
			maxlength={QUERY_CHARS}
			mono
			plain
			required
			bind:value={text}
		/>
		<FormError message={send.error ?? undefined} />
		<div class="flex flex-wrap items-center gap-4">
			{#if write}
				<ConfirmButton
					label={m.db_data_run_write()}
					title={m.db_data_run_title()}
					description={m.db_data_run_desc({ name: database.name })}
					confirmLabel={m.db_data_run_submit()}
					onconfirm={() => form?.requestSubmit()}
				/>
			{:else}
				<LoadingButton type="submit" loading={send.busy} class="tap">
					<PlayIcon />{m.db_data_run()}
				</LoadingButton>
			{/if}
			<SwitchField id="data-write" name="write" label={m.db_data_write()} bind:checked={write} />
		</div>
	</form>
</SectionCard>
{#if result}
	<!-- dup-check: allow card-refresh (the answer to one statement; running it again is the button above) -->
	<SectionCard
		title={m.db_data_result()}
		description={ran}
		data-testid="data-result"
		layout="stack"
	>
		{#if result.cut}
			<Muted>{m.db_data_result_cut({ rows: formatNumber(result.rows.length) })}</Muted>
		{/if}
		{#if columns.length}
			<RecordTable
				label={m.db_data_result()}
				testid="data-result-rows"
				items={result.rows.map((cells, id) => ({ id, cells }))}
				rowKey={(r: { id: number }) => r.id}
				empty={{ title: m.db_data_records_empty() }}
				{columns}
			/>
		{/if}
	</SectionCard>
{/if}
