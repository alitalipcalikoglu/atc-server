<script lang="ts">
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import RemoteDiskDialog from '#lib/components/disk/RemoteDiskDialog.svelte';
	import { fetchRunLog } from '#lib/backups.js';
	import { goto } from '$app/navigation';
	import { untrack } from 'svelte';
	import { toast } from '#lib/toast.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import CheckboxList from '#lib/components/app/CheckboxList.svelte';
	import FolderField from '#lib/components/app/FolderField.svelte';
	import CopyButton from '#lib/components/app/CopyButton.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import { DIALOG_LOG_CLASS } from '#lib/dialog-size.js';
	import LogView from '#lib/components/app/LogView.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import { act } from '#lib/action-url.js';
	import { generatePassword, type ActiveBackup, type OpenedCopy } from '#lib/backups.js';
	import {
		durationLabel,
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
	import Muted from '#lib/components/app/Muted.svelte';
	import { dialogsOf } from '#lib/dialogs.js';

	let {
		active = $bindable(null),
		data,
		onjob
	}: {
		active: ActiveBackup;
		data: BackupData;
		onjob: (jobId: string, title: string) => void;
	} = $props();

	const dialogs = dialogsOf(
		() => active,
		() => (active = null)
	);
	const jobOf = (d: Record<string, unknown>): string => String(d.jobId);
	let repairWhat = $state('index');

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
	/** Deleting the files of a repository is asked for anew every time. */
	let wipe = $state<'files'[]>([]);
	$effect(() => {
		if (active?.kind === 'remove') wipe = [];
	});
	$effect(() => {
		if (active?.kind === 'renameRepo') newName = active.name;
	});

	// connect form
	let repoName = $state('');
	let path = $state('');
	let password = $state('');

	// every opening starts with empty fields
	$effect(() => {
		const k = active?.kind;
		untrack(() => {
			if (k !== 'connect') return;
			repoName = '';
			path = '';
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
	const again = (opened: OpenedCopy | null): Record<string, string> =>
		opened ? { replace: '1' } : {};
	const dumpsHref = (id: string) => href(`/databases/${id}?tab=dumps`);
	let diskOpen = $state(false);
	let diskKey = $state(0);
	let diskJob = $state<string | null>(null);
	let diskJobName = $state('');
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
{:else if active?.kind === 'repair'}
	{@const a = active}
	<FormDialog
		bind:open={dialogs.repair.open}
		title={m.backup_repair_title({ name: a.name })}
		description={m.backup_repair_desc()}
		action={act('repair')}
		fields={{ repo: a.repo }}
		submitLabel={m.backup_repair_submit()}
		onsuccess={(d: Record<string, unknown>) => onjob(jobOf(d), m.jobkind_backup_repair())}
	>
		<SelectField
			id="repair-what"
			name="what"
			label={m.backup_repair_what_label()}
			help={m.backup_repair_what_help()}
			options={[
				{ value: 'index', label: m.backup_repair_index() },
				{ value: 'prune', label: m.backup_repair_prune() },
				{ value: 'snapshots', label: m.backup_repair_snapshots() }
			]}
			bind:value={repairWhat}
		/>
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
			<FolderField
				id="repo-path"
				name="path"
				label={m.backup_field_path()}
				help={m.backup_field_path_help()}
				error={errors.path}
				value={path}
				onpick={(p: string) => (path = p)}
			/>
			<div class="flex min-w-0 flex-wrap items-center gap-3">
				<Muted as="span">{m.backup_disk_missing()}</Muted>
				<Button type="button" variant="secondary" class="tap" onclick={() => (diskOpen = true)}>
					{m.rdisk_add()}
				</Button>
			</div>
			<!-- Server › Disks' own form, nested here; the mount runs as a job -->
			{#key diskKey}
				<RemoteDiskDialog
					bind:open={diskOpen}
					disk={null}
					onstarted={(id: string, name: string) => {
						diskJobName = name;
						diskJob = id;
					}}
				/>
			{/key}
			<JobDialog
				bind:jobId={diskJob}
				title={m.jobkind_remotedisk({ name: diskJobName })}
				onend={(ok: boolean) => {
					if (ok) diskKey += 1;
				}}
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
				<Notice tone="warn" title={m.backup_password_none_title()}>
					{m.backup_password_none()}
				</Notice>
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
		description={wipe.length
			? m.backup_wipe_desc({ target: a.target })
			: m.backup_remove_desc({ target: a.target })}
		action={act('remove')}
		fields={{ repo: a.repo }}
		submitLabel={wipe.length ? m.backup_wipe_submit() : m.backup_remove_submit()}
		onsuccess={(d: Record<string, unknown>) =>
			d.jobId ? onjob(jobOf(d), m.jobkind_backup_wipe()) : toast.success(m.backup_removed())}
	>
		{#if a.local}
			<CheckboxList
				id="repo-wipe"
				name="wipe"
				options={[{ value: 'files', label: m.backup_wipe_label() }]}
				bind:selected={wipe}
			/>
		{/if}
	</FormDialog>
{:else if active?.kind === 'restore'}
	{@const a = active}
	{#snippet openRestored()}
		<Button
			variant="outline"
			class="tap"
			onclick={() => (active = { kind: 'browse', path: a.opened?.path ?? '' })}
		>
			{m.backup_restore_open()}
		</Button>
	{/snippet}
	<FormDialog
		bind:open={dialogs.restore.open}
		danger={a.opened !== null}
		title={a.opened
			? m.backup_restore_again_title({ id: a.shortId })
			: m.backup_restore_title({ id: a.shortId })}
		description={a.opened
			? m.backup_restore_again_desc({ time: formatDateTime(a.opened.at), path: a.opened.path })
			: a.docker
				? m.backup_restore_docker_desc({ name: a.docker })
				: m.backup_restore_desc()}
		action={act('restore')}
		fields={{ repo: a.repo, snapshot: a.snapshot, ...again(a.opened) }}
		submitLabel={a.opened ? m.backup_again_submit() : m.backup_restore_submit()}
		extraActions={a.opened ? openRestored : undefined}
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
{:else if active?.kind === 'adoptHost'}
	{@const a = active}
	<FormDialog
		bind:open={dialogs.adoptHost.open}
		title={m.backup_other_host_title({ host: a.host })}
		description={m.backup_other_host_confirm({ host: a.host, count: a.count })}
		action={act('adoptHost')}
		fields={{ host: a.host }}
		submitLabel={m.backup_other_host_submit()}
		onsuccess={() => toast.success(m.backup_other_host_done({ host: a.host }))}
	/>
{:else if active?.kind === 'dropRestore'}
	{@const a = active}
	<FormDialog
		bind:open={dialogs.dropRestore.open}
		title={m.restore_pending_drop_title()}
		description={m.restore_pending_drop_confirm({ steps: a.steps.join('; ') })}
		action={act('dropRestore')}
		submitLabel={m.restore_pending_drop_submit()}
		danger
		onsuccess={() => toast.success(m.restore_pending_dropped())}
	/>
{:else if active?.kind === 'pullDump'}
	{@const a = active}
	{#snippet openPulled()}
		<Button variant="outline" class="tap" href={dumpsHref(a.databaseId)}>
			{m.backup_pull_open()}
		</Button>
	{/snippet}
	<FormDialog
		bind:open={dialogs.pullDump.open}
		danger={a.opened !== null}
		title={a.opened
			? m.backup_pull_again_title({ name: a.name })
			: m.backup_pull_title({ name: a.name })}
		description={a.opened
			? m.backup_pull_again_desc({
					name: a.name,
					time: formatDateTime(a.opened.at),
					file: a.opened.path.split('/').pop() ?? ''
				})
			: m.backup_pull_desc({ id: a.shortId, name: a.name })}
		action={act('pullDump')}
		fields={{ repo: a.repo, snapshot: a.snapshot, databaseId: a.databaseId, ...again(a.opened) }}
		submitLabel={a.opened ? m.backup_again_submit() : m.backup_pull_submit()}
		extraActions={a.opened ? openPulled : undefined}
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

<Dialog.Root bind:open={dialogs['run-log'].open}>
	<Dialog.Content data-testid="run-dialog">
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
				{:else}
					<LogView
						rows={logRows}
						label={m.backup_run_log()}
						empty={logText === null ? m.backup_run_log_loading() : m.backup_run_log_empty()}
						class={DIALOG_LOG_CLASS}
					/>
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
