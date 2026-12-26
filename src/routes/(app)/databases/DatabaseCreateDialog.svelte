<script lang="ts">
	// A new database: its engine, version and names. The page then shows the job and the credentials.
	import EngineVersionField from './EngineVersionField.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { act } from '#lib/action-url.js';
	import { ENGINE_IDS, ENGINES, type ConnectionInfo, type Engine } from '#lib/databases.js';
	import { jobIdOf } from '#lib/job-id.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		open = $bindable(false),
		oncreated
	}: {
		open?: boolean;
		oncreated: (id: string, info: ConnectionInfo, jobId: string | null) => void;
	} = $props();

	let name = $state('');
	let engine = $state<Engine>('postgres');
	let expose = $state(true);
	let dbName = $state('');
	let dbUser = $state('');
</script>

<FormDialog
	bind:open
	title={m.db_create_title()}
	description={m.db_create_desc()}
	action={act('create')}
	submitLabel={m.db_create_submit()}
	onsuccess={(data: Record<string, unknown>) =>
		oncreated(String(data.id), data.info as ConnectionInfo, jobIdOf(data))}
>
	{#snippet children(errors: Record<string, string>)}
		<TextField
			id="db-create-name"
			name="name"
			label={m.db_field_name()}
			error={errors.name}
			bind:value={name}
			required
		/>
		<div class="grid min-w-0 gap-4 sm:grid-cols-2">
			<SelectField
				id="db-create-engine"
				name="engine"
				label={m.db_field_engine()}
				options={ENGINE_IDS.map((id) => ({ value: id, label: ENGINES[id].label }))}
				bind:value={() => engine, (v) => (engine = v)}
				error={errors.engine}
			/>
			<EngineVersionField id="db-create-version" {engine} error={errors.version} />
		</div>
		{#if ENGINES[engine].hasUsers}
			<TextField
				id="db-create-dbname"
				name="dbName"
				label={m.db_field_dbname()}
				help={m.db_field_ident_help()}
				error={errors.dbName}
				bind:value={dbName}
			/>
			<TextField
				id="db-create-dbuser"
				name="dbUser"
				label={m.db_field_dbuser()}
				help={m.db_field_ident_help()}
				error={errors.dbUser}
				bind:value={dbUser}
			/>
		{/if}
		<SwitchRow
			id="db-create-expose"
			name="expose"
			label={m.db_field_expose()}
			description={m.db_field_expose_help()}
			bind:checked={expose}
		/>
	{/snippet}
</FormDialog>
