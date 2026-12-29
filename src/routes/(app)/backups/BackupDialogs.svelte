<script lang="ts">
	// The dialogs of the backups page: the ones that only ask are here, one with fields is a component of
	// its own, whose fields start with it.
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import FilesDialog from '#lib/components/files/FilesDialog.svelte';
	import { goto } from '$app/navigation';
	import { toast } from '#lib/toast.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { act } from '#lib/action-url.js';
	import type { ActiveBackup, OpenedCopy } from '#lib/backups.js';
	import { formatDateTime } from '#lib/format.js';
	import type { BackupData } from '#lib/server/backup/backup-view.js';
	import { href } from '#lib/href.js';
	import { dialogsOf } from '#lib/dialogs.js';
	import RepairDialog from './RepairDialog.svelte';
	import RunDialog from './RunDialog.svelte';
	import ConnectRepoDialog from './ConnectRepoDialog.svelte';
	import RemoveRepoDialog from './RemoveRepoDialog.svelte';
	import RunLogDialog from './RunLogDialog.svelte';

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

	const again = (opened: OpenedCopy | null): Record<string, string> =>
		opened ? { replace: '1' } : {};
	const dumpsHref = (id: string) => href(`/databases/${id}?tab=dumps`);
</script>

{#if active?.kind === 'install'}
	<FormDialog
		bind:open={dialogs.install.open}
		title={m.backup_install_confirm_title()}
		description={m.backup_install_confirm_desc()}
		action={act('install')}
		submitLabel={m.backup_install_submit()}
		onjob={(id: string) => onjob(id, m.backup_job_install())}
	/>
{:else if active?.kind === 'run'}
	<RunDialog bind:open={dialogs.run.open} what="run" repo={active.repo} {data} {onjob} />
{:else if active?.kind === 'check'}
	<RunDialog bind:open={dialogs.check.open} what="check" repo={active.repo} {data} {onjob} />
{:else if active?.kind === 'repair'}
	<RepairDialog bind:open={dialogs.repair.open} repo={active} {onjob} />
{:else if active?.kind === 'connect'}
	<ConnectRepoDialog bind:open={dialogs.connect.open} />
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
				value={a.name}
				required
				autofocus
			/>
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'remove'}
	<RemoveRepoDialog bind:open={dialogs.remove.open} repo={active} {onjob} />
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
		onjob={(id: string) => onjob(id, m.backup_job_restore())}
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
		onjob={(id: string) => onjob(id, m.backup_job_forget())}
	/>
{:else if active?.kind === 'deleteAllSnapshots'}
	{@const a = active}
	<FormDialog
		bind:open={dialogs.deleteAllSnapshots.open}
		danger
		title={m.backup_snapshots_delete_all_title()}
		description={a.others > 0
			? `${m.backup_snapshots_delete_all_desc({ count: a.count })} ${m.backup_snapshots_delete_all_others({ count: a.others })}`
			: m.backup_snapshots_delete_all_desc({ count: a.count })}
		action={act('deleteAllSnapshots')}
		fields={{ repo: a.repo, filter: a.filter }}
		submitLabel={m.backup_snapshots_delete_all_submit()}
		onjob={(id: string) => onjob(id, m.backup_job_forget())}
	/>
{:else if active?.kind === 'adoptHost'}
	{@const a = active}
	<FormDialog
		bind:open={dialogs.adoptHost.open}
		title={m.backup_other_host_title({ host: a.host })}
		description={m.backup_other_host_confirm({ host: a.host, count: a.count })}
		action={act('adoptHost')}
		fields={{ host: a.host, server: a.server ?? '' }}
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
		onjob={(id: string) => {
			onjob(id, m.backup_job_pull());
			toast.success(m.backup_pull_started({ name: a.name }), {
				action: {
					label: m.backup_pull_open(),
					onClick: () => void goto(dumpsHref(a.databaseId))
				}
			});
		}}
	/>
{/if}

<RunLogDialog
	bind:open={dialogs['run-log'].open}
	runId={active?.kind === 'run-log' ? active.runId : null}
	{data}
	onbrowse={(path: string) => (active = { kind: 'browse', path })}
/>

{#if active?.kind === 'browse'}
	<FilesDialog
		bind:open={dialogs.browse.open}
		title={m.backup_browse_title()}
		path={active.path}
		testid="browse-dialog"
		start={active.path}
	/>
{/if}
