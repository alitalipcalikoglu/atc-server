<script lang="ts">
	// The questions of a store template, as the install form asks them; the template editor shows
	// the same fields as its preview.
	import NewPasswordFields from '#lib/components/app/NewPasswordFields.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import * as m from '#lib/paraglide/messages.js';
	import { localText, type StoreField } from '#lib/store.js';

	let {
		fields,
		errors = {},
		idPrefix = 'store-field'
	}: {
		fields: readonly StoreField[];
		errors?: Record<string, string>;
		idPrefix?: string;
	} = $props();
	const locale = getLocale();

	const helpOf = (f: StoreField): string | undefined => {
		const own = localText(f.help, locale);
		if (f.type === 'password' && f.generate) return own || m.store_field_generated();
		return own || undefined;
	};
</script>

{#each fields as f (f.key)}
	{@const id = `${idPrefix}-${f.key}`}
	{#if f.type === 'select'}
		<SelectField
			{id}
			name="field_{f.key}"
			label={localText(f.label, locale)}
			help={helpOf(f)}
			error={errors[`field_${f.key}`]}
			options={(f.options ?? []).map((o) => ({
				value: o.value,
				label: localText(o.label, locale)
			}))}
			value={f.default ?? f.options?.[0]?.value ?? ''}
		/>
	{:else if f.type === 'password'}
		<!-- up to four of them in one form: side by side where there is room -->
		<div class="grid min-w-0 items-start gap-4 sm:grid-cols-2">
			<NewPasswordFields
				idPrefix="{idPrefix}-"
				name="field_{f.key}"
				confirmName="confirm_{f.key}"
				label={localText(f.label, locale)}
				help={helpOf(f)}
				{errors}
				maxlength={500}
				password={f.default ?? ''}
				confirm={f.default ?? ''}
				required={f.required && !f.generate}
			/>
		</div>
	{:else}
		<TextField
			{id}
			name="field_{f.key}"
			label={localText(f.label, locale)}
			help={helpOf(f)}
			error={errors[`field_${f.key}`]}
			inputmode={f.type === 'port' ? 'numeric' : f.type === 'email' ? 'email' : undefined}
			autocomplete="off"
			required={f.required}
			maxlength={500}
			value={f.default ?? ''}
		/>
	{/if}
{/each}
