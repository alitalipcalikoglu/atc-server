<script lang="ts">
	import { fetchRunLog } from '#lib/backups.js';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { untrack } from 'svelte';
	import { toast } from 'svelte-sonner';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import CheckboxList from '#lib/components/app/CheckboxList.svelte';
	import FolderField from '#lib/components/app/FolderField.svelte';
	import CopyButton from '#lib/components/app/CopyButton.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import WarnAlert from '#lib/components/app/WarnAlert.svelte';
	import { DIALOG_LOG_CLASS } from '#lib/dialog-size.js';
	import LogView from '#lib/components/app/LogView.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { actionUrl } from '#lib/action-url.js';
	import { generatePassword, type ActiveBackup } from '#lib/backups.js';
	import {
		durationLabel,
		repoKindOptions,
		runErrorLabel,
		runKindLabel,
		runState,
		triggerLabels
	} from '#lib/backup-labels.js';
	import { formatDateTime } from '#lib/format.js';
	import type { BackupData } from '#lib/server/backup-view.js';
	import * as m from '#lib/paraglide/messages.js';
	import { href } from '#lib/href.js';
	import FilesDialog from '#lib/components/files/FilesDialog.svelte';

	let {
		active = $bindable(null),
		data,
		onjob
	}: {
		active: ActiveBackup;
		data: BackupData;
		onjob: (jobId: string, title: string) => void;
	} = $props();

	/** Offered for the first repository; a second one belongs on another disk. */
	const FIRST_FOLDER = '/var/backups/atc-restic';

	type Kind = NonNullable<ActiveBackup>['kind'];
	const shown = (kind: Kind) => ({
		get open() {
			return active?.kind === kind;
		},
		set open(v: boolean) {
			if (!v && active?.kind === kind) active = null;
		}
	});
	const dialogs = {
		install: shown('install'),
		run: shown('run'),
		check: shown('check'),
		connect: shown('connect'),
		remove: shown('remove'),
		renameRepo: shown('renameRepo'),
		restore: shown('restore'),
		browse: shown('browse'),
		pullDump: shown('pullDump'),
		deleteSnapshot: shown('deleteSnapshot'),
		deleteAllSnapshots: shown('deleteAllSnapshots'),
		log: shown('run-log')
	};
	const act = (name: string): string => actionUrl(page.url.search, name);
	const jobOf = (d: Record<string, unknown>): string => String(d.jobId);

	// which repositories a backup or check runs on: the one whose menu was used, else the scheduled ones
	let targets = $state<string[]>([]);
	$effect(() => {
		const a = active;
		if (a?.kind !== 'run' && a?.kind !== 'check') return;
		untrack(() => {
			const scheduled = data.repos.filter((r) => r.scheduled);
			targets = a.repo ? [a.repo] : (scheduled.length ? scheduled : data.repos).map((r) => r.id);
		});
	});
	let newName = $state('');
	$effect(() => {
		if (active?.kind === 'renameRepo') newName = active.name;
	});

	// connect form
	let repoName = $state('');
	let kind = $state('local');
	let path = $state('');
	let user = $state('');
	let host = $state('');
	let port = $state('22');
	let keyFile = $state('');
	let knownHostsFile = $state('');
	let endpoint = $state('');
	let bucket = $state('');
	let prefix = $state('');
	let region = $state('');
	let accessKey = $state('');
	let secretKey = $state('');
	let password = $state('');

	// every opening starts with empty fields
	$effect(() => {
		const k = active?.kind;
		untrack(() => {
			if (k !== 'connect') return;
			kind = 'local';
			repoName = '';
			path = data.repos.some((r) => r.target === FIRST_FOLDER) ? '' : FIRST_FOLDER;
			user = '';
			host = '';
			port = '22';
			keyFile = '';
			knownHostsFile = '';
			endpoint = '';
			bucket = '';
			prefix = '';
			region = '';
			accessKey = '';
			secretKey = '';
			password = '';
		});
	});

	const names = $derived(Object.fromEntries(data.databases.map((d) => [d.id, d.name])));
	const dbCount = $derived(data.plan.includeDatabases ? data.databases.length : 0);
	const runOf = $derived.by(() => {
		const a = active;
		return a?.kind === 'run-log' ? (data.runs.find((r) => r.id === a.runId) ?? null) : null;
	});
	// the log text is not in the page data: fetched when the dialog opens for a non-restore run
	let logText = $state<{ runId: number; text: string } | null>(null);
	$effect(() => {
		const a = active;
		if (a?.kind !== 'run-log' || runOf?.kind === 'restore') return;
		const runId = a.runId;
		untrack(() => {
			logText = null;
			void fetchRunLog(runId).then((text) => {
				if (active?.kind === 'run-log' && active.runId === runId) logText = { runId, text };
			});
		});
	});
	const logRows = $derived(
		(logText?.text ?? '')
			.split('\n')
			.filter((l) => l !== '')
			.map((text, id) => ({ id, text }))
	);
	const dumpsHref = (id: string) => href(`/databases/${id}?tab=dumps`);
</script>

{#snippet targetFields()}
	{#if data.repos.length > 1}
		<fieldset class="min-w-0">
			<legend class="mb-1 text-sm font-medium">{m.backup_repos_title()}</legend>
			<CheckboxList
				id="repo-target"
				name="repos"
				options={data.repos.map((r) => ({ value: r.id, label: r.name }))}
				bind:selected={targets}
			/>
		</fieldset>
	{:else}
		<input type="hidden" name="repos" value={targets.join(',')} />
	{/if}
{/snippet}

{#if active?.kind === 'install'}
	<FormDialog
		bind:open={dialogs.install.open}
		title={m.backup_install_confirm_title()}
		description={m.backup_install_confirm_desc()}
		action={act('install')}
		submitLabel={m.backup_install_submit()}
		onsuccess={(d: Record<string, unknown>) => onjob(jobOf(d), m.backup_job_install())}
	/>
{:else if active?.kind === 'run'}
	<FormDialog
		bind:open={dialogs.run.open}
		title={m.backup_run_confirm_title()}
		description={m.backup_run_confirm_desc({
			paths: data.selection.paths.join(', '),
			databases: dbCount
		})}
		action={act('run')}
		submitLabel={m.backup_run_submit()}
		onsuccess={(d: Record<string, unknown>) => onjob(jobOf(d), m.backup_job_run())}
	>
		{@render targetFields()}
	</FormDialog>
{:else if active?.kind === 'check'}
	<FormDialog
		bind:open={dialogs.check.open}
		title={m.backup_check_confirm_title()}
		description={m.backup_check_confirm_desc()}
		action={act('check')}
		submitLabel={m.backup_check_submit()}
		onsuccess={(d: Record<string, unknown>) => onjob(jobOf(d), m.backup_job_check())}
	>
		{@render targetFields()}
	</FormDialog>
{:else if active?.kind === 'connect'}
	<FormDialog
		bind:open={dialogs.connect.open}
		title={m.backup_connect_title()}
		description={m.backup_connect_desc()}
		action={act('connect')}
		submitLabel={m.backup_connect_submit()}
		onsuccess={(d: Record<string, unknown>) =>
			toast.success(d.existed ? m.backup_connect_existing() : m.backup_connect_created())}
	>
		{#snippet children(errors: Record<string, string>)}
			<SelectField
				id="repo-kind"
				name="kind"
				label={m.backup_connect_kind()}
				options={repoKindOptions()}
				bind:value={kind}
			/>
			<TextField
				id="repo-name"
				name="name"
				label={m.backup_field_name()}
				help={m.backup_field_name_help()}
				maxlength={60}
				error={errors.name}
				bind:value={repoName}
			/>
			{#if kind === 'local'}
				<FolderField
					id="repo-path"
					name="path"
					label={m.backup_field_path()}
					help={m.backup_field_path_help()}
					error={errors.path}
					value={path}
					onpick={(p: string) => (path = p)}
				/>
			{:else if kind === 'sftp'}
				<TextField
					id="repo-user"
					name="user"
					label={m.backup_field_user()}
					error={errors.user}
					bind:value={user}
					required
				/>
				<TextField
					id="repo-host"
					name="host"
					label={m.backup_field_host()}
					error={errors.host}
					bind:value={host}
					required
				/>
				<TextField
					id="repo-port"
					name="port"
					label={m.backup_field_port()}
					inputmode="numeric"
					error={errors.port}
					bind:value={port}
				/>
				<TextField
					id="repo-path"
					name="path"
					label={m.backup_field_remote_path()}
					error={errors.path}
					bind:value={path}
					required
				/>
				<TextField
					id="repo-key-file"
					name="keyFile"
					label={m.backup_field_key_file()}
					help={m.backup_field_key_file_help()}
					error={errors.keyFile}
					bind:value={keyFile}
					required
				/>
				<TextField
					id="repo-known-hosts"
					name="knownHostsFile"
					label={m.backup_field_known_hosts()}
					help={m.backup_field_known_hosts_help()}
					error={errors.knownHostsFile}
					bind:value={knownHostsFile}
				/>
			{:else}
				<TextField
					id="repo-endpoint"
					name="endpoint"
					label={m.backup_field_endpoint()}
					help={m.backup_field_endpoint_help()}
					error={errors.endpoint}
					bind:value={endpoint}
					required
				/>
				<TextField
					id="repo-bucket"
					name="bucket"
					label={m.backup_field_bucket()}
					error={errors.bucket}
					bind:value={bucket}
					required
				/>
				<TextField
					id="repo-prefix"
					name="prefix"
					label={m.backup_field_prefix()}
					help={m.backup_field_optional()}
					error={errors.prefix}
					bind:value={prefix}
				/>
				<TextField
					id="repo-region"
					name="region"
					label={m.backup_field_region()}
					help={m.backup_field_region_help()}
					error={errors.region}
					bind:value={region}
				/>
				<TextField
					id="repo-access-key"
					name="accessKey"
					label={m.backup_field_access_key()}
					autocomplete="off"
					error={errors.accessKey}
					bind:value={accessKey}
					required
				/>
				<TextField
					id="repo-secret-key"
					name="secretKey"
					type="password"
					label={m.backup_field_secret_key()}
					autocomplete="off"
					error={errors.secretKey}
					bind:value={secretKey}
					required
				/>
			{/if}
			<TextField
				id="repo-password"
				name="password"
				label={m.backup_field_password()}
				help={m.backup_field_password_help()}
				autocomplete="off"
				error={errors.password}
				bind:value={password}
			/>
			<div class="flex flex-wrap items-center gap-2">
				<Button
					type="button"
					variant="secondary"
					class="tap"
					onclick={() => (password = generatePassword())}
				>
					{m.backup_password_generate()}
				</Button>
				{#if password}
					<CopyButton value={password} label={m.backup_field_password()} />
				{/if}
			</div>
			{#if password}
				<FormError title={m.backup_password_warn_title()} message={m.backup_password_warn()} />
			{:else}
				<WarnAlert title={m.backup_password_none_title()}>{m.backup_password_none()}</WarnAlert>
			{/if}
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'renameRepo'}
	{@const a = active}
	<FormDialog
		bind:open={dialogs.renameRepo.open}
		title={m.backup_repo_rename_title({ name: a.name })}
		description={m.backup_repo_rename_desc()}
		action={act('repoRename')}
		fields={{ repo: a.repo }}
		submitLabel={m.backup_repo_rename_submit()}
		onsuccess={() => toast.success(m.backup_repo_renamed())}
	>
		{#snippet children(errors: Record<string, string>)}
			<TextField
				id="repo-new-name"
				name="name"
				label={m.backup_field_name()}
				maxlength={60}
				error={errors.name}
				bind:value={newName}
				required
				autofocus
			/>
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'remove'}
	{@const a = active}
	<FormDialog
		bind:open={dialogs.remove.open}
		danger
		title={m.backup_remove_title({ name: a.name })}
		description={m.backup_remove_desc({ target: a.target })}
		action={act('remove')}
		fields={{ repo: a.repo }}
		submitLabel={m.backup_remove_submit()}
		onsuccess={() => toast.success(m.backup_removed())}
	/>
{:else if active?.kind === 'restore'}
	{@const a = active}
	<FormDialog
		bind:open={dialogs.restore.open}
		title={m.backup_restore_title({ id: a.shortId })}
		description={m.backup_restore_desc()}
		action={act('restore')}
		fields={{ repo: a.repo, snapshot: a.snapshot }}
		submitLabel={m.backup_restore_submit()}
		onsuccess={(d: Record<string, unknown>) => onjob(jobOf(d), m.backup_job_restore())}
	/>
{:else if active?.kind === 'deleteSnapshot'}
	{@const a = active}
	<FormDialog
		bind:open={dialogs.deleteSnapshot.open}
		danger
		title={m.backup_snapshot_delete_title({ id: a.shortId })}
		description={m.backup_snapshot_delete_desc({ label: a.label, time: a.time })}
		action={act('deleteSnapshot')}
		fields={{ repo: a.repo, snapshot: a.snapshot }}
		submitLabel={m.backup_snapshot_delete_submit()}
		onsuccess={(d: Record<string, unknown>) => onjob(jobOf(d), m.backup_job_forget())}
	/>
{:else if active?.kind === 'deleteAllSnapshots'}
	{@const a = active}
	<FormDialog
		bind:open={dialogs.deleteAllSnapshots.open}
		danger
		title={m.backup_snapshots_delete_all_title()}
		description={m.backup_snapshots_delete_all_desc({ count: a.count })}
		action={act('deleteAllSnapshots')}
		fields={{ repo: a.repo, filter: a.filter }}
		submitLabel={m.backup_snapshots_delete_all_submit()}
		onsuccess={(d: Record<string, unknown>) => onjob(jobOf(d), m.backup_job_forget())}
	/>
{:else if active?.kind === 'pullDump'}
	{@const a = active}
	<FormDialog
		bind:open={dialogs.pullDump.open}
		title={m.backup_pull_title({ name: a.name })}
		description={m.backup_pull_desc({ id: a.shortId, name: a.name })}
		action={act('pullDump')}
		fields={{ repo: a.repo, snapshot: a.snapshot, databaseId: a.databaseId }}
		submitLabel={m.backup_pull_submit()}
		onsuccess={(d: Record<string, unknown>) => {
			onjob(jobOf(d), m.backup_job_pull());
			toast.success(m.backup_pull_started({ name: a.name }), {
				action: {
					label: m.backup_pull_open(),
					onClick: () => void goto(dumpsHref(a.databaseId))
				}
			});
		}}
	/>
{/if}

<Dialog.Root bind:open={dialogs.log.open}>
	<Dialog.Content class="max-h-[calc(100dvh-2rem)] overflow-y-auto" data-testid="run-dialog">
		{#if runOf}
			{@const r = runOf}
			<Dialog.Header>
				<Dialog.Title>{runKindLabel(r.kind, names)}</Dialog.Title>
				<Dialog.Description>
					{m.backup_run_dialog_desc({
						time: formatDateTime(r.startedAt),
						trigger: triggerLabels[r.trigger](),
						duration: durationLabel(r.seconds)
					})}
				</Dialog.Description>
			</Dialog.Header>
			<div class="grid min-w-0 gap-4">
				<div><StatusBadge {...runState(r)} /></div>
				<FormError message={r.error ? runErrorLabel(r.error) : undefined} />
				{#if r.kind === 'restore' && r.log}
					<div class="flex min-w-0 flex-wrap items-center gap-2">
						<code class="min-w-0 flex-1 text-sm break-all">{r.log}</code>
						<CopyButton value={r.log} label={m.backup_restore_path_label()} />
						<Button
							variant="outline"
							class="tap"
							onclick={() => (active = { kind: 'browse', path: r.log })}
						>
							{m.backup_restore_open()}
						</Button>
					</div>
				{:else if logText === null}
					<p class="text-sm text-muted-foreground" aria-busy="true">{m.backup_run_log_loading()}</p>
				{:else if logRows.length > 0}
					<LogView rows={logRows} label={m.backup_run_log()} class={DIALOG_LOG_CLASS} />
				{:else}
					<p class="text-sm text-muted-foreground">{m.backup_run_log_empty()}</p>
				{/if}
				<div class="flex justify-end">
					<Dialog.Close>
						{#snippet child({ props })}
							<Button {...props} variant="secondary" class="tap">{m.job_close()}</Button>
						{/snippet}
					</Dialog.Close>
				</div>
			</div>
		{/if}
	</Dialog.Content>
</Dialog.Root>

{#if active?.kind === 'browse'}
	<FilesDialog
		bind:open={dialogs.browse.open}
		title={m.backup_browse_title()}
		path={active.path}
		testid="browse-dialog"
		start={active.path}
	/>
{/if}
