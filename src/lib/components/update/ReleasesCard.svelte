<script lang="ts">
	import { jobIdOf } from '#lib/job-id.js';
	import type { RefreshScope } from '#lib/refresh.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import PackageIcon from '@lucide/svelte/icons/package';
	import FileTextIcon from '@lucide/svelte/icons/file-text';
	import Undo2Icon from '@lucide/svelte/icons/undo-2';
	import ReleaseNotes from '#lib/components/app/ReleaseNotes.svelte';
	import RowIconButton from '#lib/components/app/RowIconButton.svelte';
	import ViewDialog from '#lib/components/app/ViewDialog.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { routeAction } from '#lib/action-url.js';
	import { formatDateTime } from '#lib/format.js';
	import { formatVersion } from '#lib/updates.js';
	import type { UpdatesData } from '#lib/server/panel/update-view.js';
	import * as m from '#lib/paraglide/messages.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RunningWork from './RunningWork.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';

	let {
		data,
		onrun,
		refreshScope
	}: {
		data: UpdatesData;
		/** A switch was started: the page opens the progress dialog for it. */
		onrun: (id: string) => void;
		/** What its "Yenile" reloads: the page's scope; all page data when not given. */
		refreshScope?: RefreshScope;
	} = $props();

	type Row = {
		path: string;
		version: string;
		installedAt: string;
		notes: string;
		unreadable?: boolean;
	};
	const releases = $derived(data.releases);
	const busy = $derived(data.last?.status === 'running');

	// another pm2 came with the active release: renewing is worth it, not only possible
	const behind = $derived(releases?.pm2Behind ?? null);
	const newer = $derived(
		behind?.from && behind.to && behind.from !== behind.to
			? { from: behind.from, to: behind.to }
			: null
	);
	let jobId = $state<string | null>(null);
	let waitJob = $state<string | null>(null);

	let open = $state(false);
	let target = $state<Row | null>(null);
	let notesOpen = $state(false);
	let notesOf = $state<Row | null>(null);

	function showNotes(row: Row): void {
		notesOf = row;
		notesOpen = true;
	}

	function ask(row: Row): void {
		target = row;
		open = true;
	}
</script>

{#snippet versionCell(row: Row)}
	{@const active = row.path === releases?.current}
	<div class="flex flex-wrap items-center gap-2">
		<span class="font-medium">{row.unreadable ? row.version : formatVersion(row.version)}</span>
		{#if row.unreadable}<StatusBadge tone="warn" text={m.selfupdate_unreadable()} />{/if}
		{#if active}<StatusBadge tone="ok" text={m.selfupdate_active()} />{/if}
		{#if row.path === releases?.pm2}<StatusBadge tone="muted" text={m.selfupdate_pm2()} />{/if}
	</div>
	{#if behind && row.path === releases?.pm2}
		<Muted>
			{behind.unguarded
				? m.selfupdate_pm2_unguarded()
				: newer
					? m.selfupdate_pm2_outdated(newer)
					: m.selfupdate_pm2_help()}
		</Muted>
		<div class="mt-2">
			<ConfirmForm
				action={routeAction('/settings', 'updateRenewPm2')}
				label={m.selfupdate_pm2_renew()}
				title={m.selfupdate_pm2_renew_title()}
				description={behind.running > 0
					? m.selfupdate_pm2_renew_desc({ count: behind.running })
					: m.selfupdate_pm2_renew_desc_none()}
				confirmLabel={m.selfupdate_pm2_renew_submit()}
				done={(d: Record<string, unknown> | undefined) => void (jobId = jobIdOf(d))}
			/>
		</div>
	{/if}
	<div class="text-sm text-muted-foreground sm:hidden">
		{formatDateTime(row.installedAt)}
	</div>
{/snippet}

<SectionCard title={m.selfupdate_releases_title()} description={m.selfupdate_releases_desc()}>
	{#snippet tools()}
		<RefreshButton scope={refreshScope} />
	{/snippet}
	<RecordTable
		label={m.selfupdate_releases_title()}
		items={releases?.items ?? []}
		empty={{
			icon: PackageIcon,
			title: m.selfupdate_releases_empty_title(),
			description: m.selfupdate_releases_empty_desc()
		}}
		rowKey={(row: Row) => row.path}
		row={() => ({ 'data-testid': 'release-row' })}
		columns={[
			{ label: m.selfupdate_col_version(), main: true, wrap: true, cell: versionCell },
			{
				label: m.selfupdate_col_installed(),
				hideBelow: 'sm',
				text: (row: Row) => formatDateTime(row.installedAt)
			}
		]}
	>
		{#snippet actions(row: Row)}
			{@const active = row.path === releases?.current}
			{@const version = row.unreadable ? row.version : formatVersion(row.version)}
			<div class="inline-flex items-center gap-1">
				{#if !row.unreadable}
					<RowIconButton
						icon={FileTextIcon}
						label={m.selfupdate_notes_open({ version })}
						onclick={() => showNotes(row)}
					/>
				{/if}
				{#if !active}
					{#if !row.unreadable}
						<RowIconButton
							icon={Undo2Icon}
							label={m.selfupdate_switch({ version })}
							disabled={busy}
							onclick={() => ask(row)}
						/>
					{/if}
					{#if row.path !== releases?.pm2}
						<ConfirmForm
							action={routeAction('/settings', 'updateRemoveRelease')}
							fields={{ path: row.path }}
							iconComponent={Trash2Icon}
							label={m.selfupdate_release_remove_label({
								version: formatVersion(row.version)
							})}
							title={m.selfupdate_release_remove_title({
								version: formatVersion(row.version)
							})}
							description={m.selfupdate_release_remove_desc()}
							confirmLabel={m.selfupdate_release_remove_confirm()}
							done={() => m.selfupdate_release_removed({ version: formatVersion(row.version) })}
						/>
					{/if}
				{/if}
			</div>
		{/snippet}
	</RecordTable>
</SectionCard>

<FormDialog
	bind:open
	danger
	title={m.selfupdate_switch_title({ version: formatVersion(target?.version ?? '') })}
	description={m.selfupdate_switch_desc()}
	action={routeAction('/settings', 'updateSwitch')}
	fields={{ path: target?.path ?? '' }}
	submitLabel={m.selfupdate_switch_submit()}
	onsuccess={(d: Record<string, unknown>) => {
		if (typeof d.updateId === 'string') onrun(d.updateId);
	}}
	onjob={(id: string) => (waitJob = id)}
>
	<RunningWork id="switch-wait" />
</FormDialog>

<ViewDialog
	bind:open={notesOpen}
	title={m.selfupdate_notes_title({ version: formatVersion(notesOf?.version ?? '') })}
	testid="release-notes-dialog"
>
	<ReleaseNotes notes={notesOf?.notes ?? ''} tall />
</ViewDialog>
<JobDialog bind:jobId title={m.jobkind_panel_pm2()} />
<JobDialog bind:jobId={waitJob} title={m.jobkind_panel_update_wait()} />
