<script lang="ts">
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import FormError from '#lib/components/app/FormError.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import WarnAlert from '#lib/components/app/WarnAlert.svelte';
	import { actionUrl } from '#lib/action-url.js';
	import { ENGINES, type ActiveDatabase, type DatabaseSummary } from '#lib/databases.js';
	import * as m from '#lib/paraglide/messages.js';
	import { postAction } from '#lib/post-action.js';
	import type { ActionOutcome } from '#lib/services.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';

	let {
		database,
		active = $bindable(null)
	}: { database: DatabaseSummary; active: ActiveDatabase } = $props();

	const act = (name: string): string => actionUrl(page.url.search, name);
	const hasUsers = $derived(ENGINES[database.engine].hasUsers);
	// the form starts from the saved values and follows them after a save
	let name = $derived(database.name);
	let dbName = $derived(database.dbName ?? '');
	let dbUser = $derived(database.dbUser ?? '');
	let expose = $derived(database.port !== null);
	let busy = $state(false);
	let error = $state<string | null>(null);
	let fieldErrors = $state<Record<string, string>>({});
	let jobId = $state<string | null>(null);
	let jobTitle = $state(m.db_job_update());
	const rebuilds = $derived(
		(hasUsers && (dbName !== (database.dbName ?? '') || dbUser !== (database.dbUser ?? ''))) ||
			expose !== (database.port !== null)
	);

	async function save(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		busy = true;
		error = null;
		fieldErrors = {};
		const res = await postAction(act('update'), {
			id: database.id,
			name,
			dbName: hasUsers ? dbName : '',
			dbUser: hasUsers ? dbUser : '',
			expose: String(expose)
		});
		busy = false;
		if (!res.ok) {
			error = res.error;
			fieldErrors = res.fieldErrors;
			return;
		}
		if (typeof res.data.jobId === 'string') {
			jobTitle = m.db_job_update();
			jobId = res.data.jobId;
		} else if (res.data.unchanged) toast.info(m.db_settings_unchanged());
		else toast.success(m.db_settings_saved());
	}
</script>

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.db_settings_title()}</h2></Card.Title>
		<Card.Description>{m.db_settings_desc()}</Card.Description>
	</Card.Header>
	<Card.Content>
		<form onsubmit={save} class="flex flex-col gap-4" data-testid="db-settings-form">
			<FormError message={error ?? undefined} />
			<TextField
				id="db-settings-name"
				name="name"
				label={m.db_field_name()}
				error={fieldErrors.name}
				bind:value={name}
				required
			/>
			{#if hasUsers}
				<TextField
					id="db-settings-dbname"
					name="dbName"
					label={m.db_field_dbname()}
					help={database.engine === 'mariadb'
						? m.db_error_dbname_fixed()
						: m.db_settings_ident_help()}
					error={fieldErrors.dbName}
					readonly={database.engine === 'mariadb'}
					bind:value={dbName}
				/>
				<TextField
					id="db-settings-dbuser"
					name="dbUser"
					label={m.db_field_dbuser()}
					help={m.db_settings_ident_help()}
					error={fieldErrors.dbUser}
					bind:value={dbUser}
				/>
			{/if}
			<SettingRow label={m.db_field_expose()} description={m.db_field_expose_help()}>
				{#snippet control()}
					<Switch id="db-settings-expose" aria-label={m.db_field_expose()} bind:checked={expose} />
				{/snippet}
			</SettingRow>
			{#if rebuilds}
				<WarnAlert title={m.db_settings_rebuild_title()}>{m.db_settings_rebuild_desc()}</WarnAlert>
			{/if}
			<div class="flex justify-end">
				<LoadingButton type="submit" loading={busy} class="tap">
					{m.db_settings_save()}
				</LoadingButton>
			</div>
		</form>
	</Card.Content>
</Card.Root>

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.db_password_title()}</h2></Card.Title>
		<Card.Description>{m.db_password_desc()}</Card.Description>
	</Card.Header>
	<Card.Content>
		<SettingRow label={m.db_password_label()} description={m.db_password_help()}>
			{#snippet control()}
				<ConfirmForm
					action={act('password')}
					fields={{ id: database.id }}
					label={m.db_password_action()}
					title={m.db_password_confirm_title()}
					description={m.db_password_confirm_desc({ name: database.name })}
					confirmLabel={m.db_password_confirm()}
					onresult={(r: ActionOutcome) => {
						if (r.type === 'success' && typeof r.data?.jobId === 'string') {
							jobTitle = m.db_job_password();
							jobId = r.data.jobId;
						} else if (r.type === 'success' && typeof r.data?.error === 'string')
							toast.error(r.data.error);
					}}
				/>
			{/snippet}
		</SettingRow>
	</Card.Content>
</Card.Root>

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.db_danger_title()}</h2></Card.Title>
		<Card.Description>{m.db_danger_desc()}</Card.Description>
	</Card.Header>
	<Card.Content>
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
	</Card.Content>
</Card.Root>

<JobDialog bind:jobId title={jobTitle} />
