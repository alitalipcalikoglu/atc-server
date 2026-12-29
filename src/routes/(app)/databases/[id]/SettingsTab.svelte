<script lang="ts">
	import { jobIdOf } from '#lib/job-id.js';
	import { enhance } from '$app/forms';
	import { toast } from '#lib/toast.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import FormError from '#lib/components/app/FormError.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import NumberField from '#lib/components/app/NumberField.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import { act } from '#lib/action-url.js';
	import { ENGINES, type ActiveDatabase, type DatabaseSummary } from '#lib/databases.js';
	import * as m from '#lib/paraglide/messages.js';
	import { FormSubmit } from '#lib/form-submit.svelte.js';
	import { Edited } from '#lib/edited.svelte.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';

	let {
		database,
		memorySuggestMb,
		active = $bindable(null)
	}: { database: DatabaseSummary; memorySuggestMb: number; active: ActiveDatabase } = $props();

	const engine = $derived(ENGINES[database.engine]);
	const hasUsers = $derived(engine.hasUsers);
	// the form starts from the saved values and follows them after a save
	const name = new Edited(() => database.name);
	const dbName = new Edited(() => database.dbName ?? '');
	const dbUser = new Edited(() => database.dbUser ?? '');
	const expose = new Edited(() => database.port !== null);
	const memory = new Edited(() => (database.memoryMb ? String(database.memoryMb) : ''));
	const replicaSet = new Edited(() => database.replicaSet === true);
	const settled = () => {
		for (const field of [name, dbName, dbUser, memory]) field.settle(field.value);
		for (const field of [expose, replicaSet]) field.settle(field.value);
	};
	let jobId = $state<string | null>(null);
	let jobTitle = $state(m.db_job_update());
	const rebuilds = $derived(
		(hasUsers && (dbName.changed || dbUser.changed)) ||
			expose.changed ||
			memory.changed ||
			replicaSet.changed
	);

	const send = new FormSubmit({
		onok: (data) => {
			settled();
			if (typeof data.jobId === 'string') {
				jobTitle = m.db_job_update();
				jobId = data.jobId;
			} else if (data.unchanged) toast.info(m.db_settings_unchanged());
			else toast.success(m.db_settings_saved());
		}
	});
</script>

<SectionCard title={m.db_settings_title()} description={m.db_settings_desc()}>
	<form
		method="POST"
		action={act('update')}
		class="flex flex-col gap-4"
		data-testid="db-settings-form"
		use:enhance={send.enhance}
	>
		<input type="hidden" name="id" value={database.id} />
		{#if !hasUsers}
			<input type="hidden" name="dbName" value="" />
			<input type="hidden" name="dbUser" value="" />
		{/if}
		<FormError message={send.error ?? undefined} />
		<TextField
			id="db-settings-name"
			name="name"
			label={m.db_field_name()}
			error={send.fieldErrors.name}
			bind:value={name.value}
			required
		/>
		{#if hasUsers}
			<TextField
				id="db-settings-dbname"
				name="dbName"
				label={m.db_field_dbname()}
				help={engine.renamesDatabase
					? m.db_settings_ident_help()
					: m.db_error_dbname_fixed({ engine: engine.label })}
				error={send.fieldErrors.dbName}
				readonly={!engine.renamesDatabase}
				bind:value={dbName.value}
			/>
			<TextField
				id="db-settings-dbuser"
				name="dbUser"
				label={m.db_field_dbuser()}
				help={m.db_settings_ident_help()}
				error={send.fieldErrors.dbUser}
				bind:value={dbUser.value}
			/>
		{/if}
		<SwitchRow
			id="db-settings-expose"
			name="expose"
			label={m.db_field_expose()}
			description={m.db_field_expose_help()}
			bind:checked={expose.value}
		/>
		{#if database.engine === 'mongodb'}
			<SwitchRow
				id="db-settings-replica"
				name="replicaSet"
				label={m.db_field_replica()}
				description={m.db_field_replica_help()}
				bind:checked={replicaSet.value}
			/>
			{#if replicaSet.changed && replicaSet.value}
				<Notice tone="info" title={m.db_replica_url_title()}>
					{m.db_replica_url_desc()}
				</Notice>
			{/if}
		{/if}
		<NumberField
			id="db-settings-memory"
			name="memoryMb"
			label={m.db_field_memory()}
			help={hasUsers
				? m.db_field_memory_help({ suggest: memorySuggestMb })
				: m.db_field_memory_help_kv({ suggest: memorySuggestMb })}
			error={send.fieldErrors.memoryMb}
			suffix="MB"
			min={engine.minMemoryMb}
			max={4194304}
			bind:value={memory.value}
		/>
		{#if rebuilds}
			<Notice tone="warn" title={m.db_settings_rebuild_title()}>
				{m.db_settings_rebuild_desc()}
			</Notice>
		{/if}
		<div class="flex justify-end">
			<LoadingButton type="submit" loading={send.busy} class="tap">
				{m.db_settings_save()}
			</LoadingButton>
		</div>
	</form>
</SectionCard>

<CardGrid>
	<SectionCard title={m.db_password_title()} description={m.db_password_desc()}>
		<SettingRow label={m.db_password_label()} description={m.db_password_help()}>
			{#snippet control()}
				<ConfirmForm
					action={act('password')}
					fields={{ id: database.id }}
					label={m.db_password_action()}
					title={m.db_password_confirm_title()}
					description={m.db_password_confirm_desc({ name: database.name })}
					confirmLabel={m.db_password_confirm()}
					done={(data: Record<string, unknown>) => {
						jobTitle = m.db_job_password();
						jobId = jobIdOf(data);
					}}
				/>
			{/snippet}
		</SettingRow>
	</SectionCard>

	<SectionCard title={m.db_danger_title()} description={m.db_danger_desc()}>
		<SettingRow label={m.db_delete_label()} description={m.db_delete_help()}>
			{#snippet control()}
				<Button
					type="button"
					variant="outline"
					class="tap border-destructive/50 text-destructive hover:text-destructive"
					onclick={() => (active = { kind: 'delete', database })}
				>
					{m.db_delete()}
				</Button>
			{/snippet}
		</SettingRow>
	</SectionCard>
</CardGrid>

<JobDialog bind:jobId title={jobTitle} />
