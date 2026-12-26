<script lang="ts">
	import { untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { toast } from '#lib/toast.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import ForgetField from '#lib/components/app/ForgetField.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { act } from '#lib/action-url.js';
	import {
		ENGINE_IDS,
		imageVersion,
		ENGINES,
		type ActiveDatabase,
		type ConnectionInfo,
		type Engine
	} from '#lib/databases.js';
	import * as m from '#lib/paraglide/messages.js';
	import ConnectionPanel from './ConnectionPanel.svelte';
	import EngineVersionField from './EngineVersionField.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import { href } from '#lib/href.js';
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';
	import { dialogsOf } from '#lib/dialogs.js';

	let { active = $bindable(null) }: { active: ActiveDatabase } = $props();

	const dialogs = dialogsOf(
		() => active,
		() => (active = null)
	);

	// ---- create form ----
	let name = $state('');
	let engine = $state<Engine>('postgres');
	let expose = $state(true);
	let dbName = $state('');
	let dbUser = $state('');
	$effect(() => {
		if (active?.kind !== 'create') return;
		untrack(() => {
			name = '';
			engine = 'postgres';
			expose = true;
			dbName = '';
			dbUser = '';
		});
	});

	// ---- after creation: provision job, then the credentials once ----
	type Created = { id: string; info: ConnectionInfo };
	let jobId = $state<string | null>(null);
	let jobTitle = $state<string>(m.db_job_provision());
	let created = $state<Created | null>(null);
	let creds = $state(false);
	let wasRunning = false;
	$effect(() => {
		const running = jobId !== null;
		if (wasRunning && !running && created) creds = true;
		wasRunning = running;
	});
	function closeCreds(open: boolean): void {
		creds = open;
		if (!open && created) {
			const id = created.id;
			created = null;
			void goto(href(`/databases/${id}`));
		}
	}
</script>

{#if active?.kind === 'create'}
	<FormDialog
		bind:open={dialogs.create.open}
		title={m.db_create_title()}
		description={m.db_create_desc()}
		action={act('create')}
		submitLabel={m.db_create_submit()}
		onsuccess={(data: Record<string, unknown>) => {
			created = { id: String(data.id), info: data.info as ConnectionInfo };
			jobTitle = m.db_job_provision();
			jobId = String(data.jobId);
		}}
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
{:else if active && (active.kind === 'restart' || active.kind === 'start')}
	{@const d = active.database}
	{@const kind = active.kind}
	<FormDialog
		bind:open={dialogs[kind].open}
		title={kind === 'restart'
			? m.db_restart_title({ name: d.name })
			: m.db_start_title({ name: d.name })}
		description={kind === 'restart' ? m.db_restart_desc() : m.db_start_desc()}
		action={act('control')}
		fields={{ id: d.id, action: kind }}
		submitLabel={kind === 'restart' ? m.db_restart_submit() : m.db_start_submit()}
		onsuccess={() =>
			toast.success(
				kind === 'restart' ? m.db_restart_done({ name: d.name }) : m.db_start_done({ name: d.name })
			)}
	/>
{:else if active?.kind === 'stop'}
	{@const d = active.database}
	<FormDialog
		bind:open={dialogs.stop.open}
		danger
		title={m.db_stop_title({ name: d.name })}
		description={m.db_stop_desc()}
		action={act('control')}
		fields={{ id: d.id, action: 'stop' }}
		submitLabel={m.db_stop_submit()}
		onsuccess={() => toast.success(m.db_stop_done({ name: d.name }))}
	/>
{:else if active?.kind === 'delete'}
	{@const d = active.database}
	<FormDialog
		bind:open={dialogs.delete.open}
		danger
		title={m.db_delete_title({ name: d.name })}
		description={m.db_delete_desc({ container: d.containerName })}
		action={act('delete')}
		fields={{ id: d.id }}
		submitLabel={m.db_delete_submit()}
		onsuccess={() => {
			toast.success(m.db_delete_done({ name: d.name }));
			void goto(href('/databases'));
		}}
	>
		<ForgetField id="db-forget" label={m.db_delete_forget()} help={m.db_delete_forget_help()} />
	</FormDialog>
{:else if active?.kind === 'upgrade'}
	{@const d = active.database}
	<FormDialog
		bind:open={dialogs.upgrade.open}
		title={m.docker_update_title({ name: d.name })}
		description={m.db_upgrade_desc({ image: d.image })}
		action={act('upgrade')}
		fields={{ id: d.id }}
		submitLabel={m.docker_update_submit()}
		onsuccess={(data: Record<string, unknown>) => {
			jobTitle = m.db_job_upgrade({ name: d.name });
			jobId = String(data.jobId);
		}}
	/>
{:else if active?.kind === 'version'}
	{@const d = active.database}
	<FormDialog
		bind:open={dialogs.version.open}
		danger
		title={m.db_version_title({ name: d.name })}
		description={m.db_version_desc({ version: imageVersion(d.image) })}
		action={act('version')}
		fields={{ id: d.id }}
		submitLabel={m.db_version_submit()}
		onsuccess={(data: Record<string, unknown>) => {
			jobTitle = m.db_job_version({ name: d.name });
			jobId = String(data.jobId);
		}}
	>
		{#snippet children(errors: Record<string, string>)}
			<EngineVersionField
				id="db-version"
				engine={d.engine}
				initial={imageVersion(d.image)}
				error={errors.version}
			/>
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'rebuild' || active?.kind === 'retry'}
	{@const d = active.database}
	{@const again = active.kind === 'retry'}
	<FormDialog
		bind:open={dialogs[again ? 'retry' : 'rebuild'].open}
		title={again ? m.db_retry_title({ name: d.name }) : m.db_rebuild_title({ name: d.name })}
		description={again
			? m.db_retry_desc({ container: d.containerName })
			: m.db_rebuild_desc({ container: d.containerName })}
		action={act('rebuild')}
		fields={{ id: d.id }}
		submitLabel={again ? m.db_retry_submit() : m.db_rebuild_submit()}
		onsuccess={(data: Record<string, unknown>) => {
			jobTitle = m.db_job_rebuild({ name: d.name });
			jobId = String(data.jobId);
		}}
	/>
{/if}

<JobDialog bind:jobId title={jobTitle} />

<Dialog.Root bind:open={() => creds, closeCreds}>
	<Dialog.Content data-testid="credentials-dialog">
		<Dialog.Header>
			<Dialog.Title>{m.db_creds_title()}</Dialog.Title>
			<Dialog.Description>{m.db_creds_desc()}</Dialog.Description>
		</Dialog.Header>
		{#if created}
			<ConnectionPanel info={created.info} revealed toggle={false} />
		{/if}
		<div class="flex justify-end">
			<Button class="tap" onclick={() => closeCreds(false)}>{m.db_creds_done()}</Button>
		</div>
	</Dialog.Content>
</Dialog.Root>
