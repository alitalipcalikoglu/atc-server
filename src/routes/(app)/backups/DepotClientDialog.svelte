<script lang="ts">
	// A server that keeps its backups here: added, or its limits changed.
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import SizeField from '#lib/components/app/SizeField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { act } from '#lib/action-url.js';
	import { DEPOT_KEEP_DAYS, DEPOT_QUIET_DAYS, type DepotView } from '#lib/depot.js';
	import * as m from '#lib/paraglide/messages.js';
	import { toast } from '#lib/toast.js';

	let {
		open = $bindable(),
		client,
		onjob
	}: {
		open: boolean;
		/** Null: a new one. */
		client: DepotView['clients'][number] | null;
		/** `user`: the account of the server that was added. */
		onjob: (jobId: string, user: string | null) => void;
	} = $props();

	const GB = 1024 ** 3;
	const MB = 1024 ** 2;
	// svelte-ignore state_referenced_locally
	const start = client;
	const whole = start?.maxBytes ? start.maxBytes % GB === 0 : true;
	let name = $state(start?.name ?? '');
	let keepDays = $state(String(start?.keepDays ?? 90));
	let quietDays = $state(String(start?.quietDays ?? 2));
	let max = $state(start?.maxBytes ? String(start.maxBytes / (whole ? GB : MB)) : '');
	let maxUnit = $state<'MB' | 'GB'>(whole ? 'GB' : 'MB');
</script>

<FormDialog
	bind:open
	title={start ? m.depot_edit_title({ name: start.name }) : m.depot_add_title()}
	description={start ? m.depot_edit_desc() : m.depot_add_desc()}
	action={act(start ? 'depotEdit' : 'depotAdd')}
	fields={start ? { user: start.user } : {}}
	submitLabel={start ? m.depot_edit_submit() : m.depot_add_submit()}
	onjob={(id: string, d: Record<string, unknown>) =>
		onjob(id, typeof d.user === 'string' ? d.user : null)}
	onsuccess={(d: Record<string, unknown>) => {
		if (!d.jobId) toast.success(m.depot_edit_done());
	}}
>
	{#snippet children(errors: Record<string, string>)}
		<TextField
			id="depot-name"
			name="name"
			label={m.depot_name()}
			help={m.depot_name_help()}
			maxlength={60}
			error={errors.name}
			required
			bind:value={name}
		/>
		<SelectField
			id="depot-keep"
			name="keepDays"
			label={m.depot_keep()}
			help={m.depot_keep_help()}
			options={DEPOT_KEEP_DAYS.map((d) => ({
				value: String(d),
				label: m.depot_days({ days: d })
			}))}
			bind:value={keepDays}
		/>
		<SizeField
			id="depot-max"
			name="max"
			label={m.depot_max()}
			help={m.depot_max_help()}
			error={errors.max}
			bind:value={max}
			bind:unit={maxUnit}
			minBytes={GB}
		/>
		<SelectField
			id="depot-quiet"
			name="quietDays"
			label={m.depot_quiet()}
			help={m.depot_quiet_help()}
			options={DEPOT_QUIET_DAYS.map((d) => ({
				value: String(d),
				label: d === 0 ? m.depot_quiet_never() : m.depot_days({ days: d })
			}))}
			bind:value={quietDays}
		/>
	{/snippet}
</FormDialog>
