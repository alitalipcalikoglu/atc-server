<script lang="ts">
	// The window of one row: every value whole, and only what was changed is sent.
	import { resolve } from '$app/paths';
	import type { Replies } from '#lib/api-replies.js';
	import CheckboxField from '#lib/components/app/CheckboxField.svelte';
	import DialogLoading from '#lib/components/app/DialogLoading.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import { act } from '#lib/action-url.js';
	import type { DataField } from '#lib/db-data.js';
	import { changedValues, editOf, type FieldEdit, takesEmptyText } from '#lib/db-data-form.js';
	import { getJson, ReplyError } from '#lib/get-json.js';
	import * as m from '#lib/paraglide/messages.js';
	import { toast } from '#lib/toast.js';
	import { onMount } from 'svelte';

	let {
		open = $bindable(),
		databaseId,
		object,
		table,
		rowKey
	}: {
		open: boolean;
		databaseId: string;
		object: string;
		/** The name of the table, for people. */
		table: string;
		/** Null: a new row. */
		rowKey: string | null;
	} = $props();

	let fields = $state.raw<DataField[] | null>(null);
	let edits = $state<FieldEdit[]>([]);
	let failed = $state<string | null>(null);
	const fresh = $derived(rowKey === null);
	const changed = $derived(changedValues(fields ?? [], edits, fresh));
	const none = $derived(!fresh && Object.keys(changed.values).length === 0);

	onMount(() => {
		const params = new URLSearchParams({ object, ...(rowKey === null ? {} : { key: rowKey }) });
		getJson<Replies['databases/row']>(
			`${resolve('/api/databases/[id]/row', { id: databaseId })}?${params.toString()}`
		).then(
			(r) => {
				edits = r.fields.map(editOf);
				fields = r.fields;
			},
			(e: unknown) => (failed = (e instanceof ReplyError ? e.said : null) ?? m.dialog_load_failed())
		);
	});

	const rowsOf = (f: DataField): number =>
		f.type === 'json' || (f.value?.includes('\n') ?? false)
			? 12
			: (f.value?.length ?? 0) > 80
				? 4
				: 1;
</script>

<FormDialog
	bind:open
	size="md"
	title={fresh ? m.db_data_new_title() : m.db_data_edit_title()}
	description={fresh ? m.db_data_new_desc({ table }) : m.db_data_edit_desc({ table })}
	action={act('dataSave')}
	fields={{
		object,
		...(rowKey === null ? {} : { key: rowKey }),
		values: JSON.stringify(changed.values),
		was: JSON.stringify(changed.was)
	}}
	submitLabel={m.db_data_save()}
	disabled={fields === null || none}
	onsuccess={() => toast.success(m.db_data_saved())}
>
	{#if failed}
		<FormError message={failed} />
	{:else if fields === null}
		<DialogLoading />
	{:else}
		{#each fields as f, i (f.name)}
			<div class="flex min-w-0 flex-col gap-1" data-testid="data-field" data-name={f.name}>
				{#if f.editable}
					<TextareaField
						id="data-field-{i}"
						label={f.name}
						help={f.type}
						mono
						plain
						rows={rowsOf(f)}
						bind:value={
							() => edits[i].text, (text) => (edits[i] = { text, nothing: fresh && !text })
						}
					/>
					{#if f.nullable && !fresh}
						<CheckboxField
							id="data-null-{i}"
							label={m.db_data_null()}
							bind:checked={edits[i].nothing}
						/>
					{/if}
					{#if fresh && f.value === null && takesEmptyText(f)}
						<CheckboxField
							id="data-empty-{i}"
							label={m.db_data_empty_text()}
							bind:checked={
								() => !edits[i].nothing && !edits[i].text,
								(on) => (edits[i] = { text: '', nothing: !on })
							}
						/>
					{/if}
				{:else if !fresh}
					<TextareaField
						id="data-field-{i}"
						label={f.name}
						help={f.first
							? m.db_data_field_first({ type: f.type, ...f.first })
							: m.db_data_field_read({ type: f.type })}
						mono
						plain
						readonly
						rows={rowsOf(f)}
						value={f.value ?? 'NULL'}
					/>
				{/if}
			</div>
		{/each}
	{/if}
</FormDialog>
