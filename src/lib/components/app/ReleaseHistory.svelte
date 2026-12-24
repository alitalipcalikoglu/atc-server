<script lang="ts">
	import type { RefreshScope } from '#lib/refresh.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import { AUTO_DEPLOY_ACTOR } from '#lib/apps.js';
	import DeployDiagnosis from '#lib/components/app/DeployDiagnosis.svelte';
	import { untrack } from 'svelte';
	import { fetchDeployLog } from '#lib/apps.js';
	import FileTextIcon from '@lucide/svelte/icons/file-text';
	import FolderOpenIcon from '@lucide/svelte/icons/folder-open';
	import HistoryIcon from '@lucide/svelte/icons/history';
	import BrushCleaningIcon from '@lucide/svelte/icons/brush-cleaning';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import Undo2Icon from '@lucide/svelte/icons/undo-2';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import { DIALOG_LOG_CLASS } from '#lib/dialog-size.js';
	import LogView from '#lib/components/app/LogView.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import type { Tone } from '#lib/components/app/tone.js';
	import { formatBytes, formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import { deploySeconds, releaseLabel, shortCommit, splitDuration } from '#lib/sites.js';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import DangerIconButton from '#lib/components/app/DangerIconButton.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import { act } from '#lib/action-url.js';
	import DbChangeNotice from '#lib/components/app/DbChangeNotice.svelte';
	import type { DbChange } from '#lib/apps.js';

	type Status = 'running' | 'ok' | 'failed' | 'rolled_back' | 'cancelled';
	type Kind = 'git' | 'archive' | 'rollback' | 'restore' | 'resume';
	type Release = {
		id: number;
		kind: Kind;
		status: Status;
		actor: string;
		startedAt: string;
		finishedAt: string | null;
		releaseDir: string | null;
		commit: string | null;
		error: string | null;
		/** Whether the release directory still exists and how much it takes (apps only). */
		onDisk?: boolean;
		bytes?: number | null;
		/** What the deploy did to the app's databases (apps only). */
		dbChange?: DbChange | null;
	};
	/** A release directory without a deploy record (leftover of an interrupted run). */
	type OrphanDir = { name: string; path: string; bytes: number | null; mtime: string };
	/** Disk bookkeeping of an app's releases; the page that offers cleanup actions passes it. */
	export type ReleaseCleanup = {
		dirCount: number;
		dirBytes: number;
		failed: { records: number; bytes: number };
		/** What the package managers keep between deploys (apps only). */
		cacheBytes?: number;
		orphans: OrphanDir[];
	};

	let {
		releases,
		current,
		rollbackTitle,
		rollbackDescription,
		onjob,
		cleanup = null,
		onfiles,
		refreshScope
	}: {
		releases: readonly Release[];
		current: string | null;
		rollbackTitle: string;
		/** Impact text of the rollback confirm; receives the release directory name. */
		rollbackDescription: (release: string) => string;
		onjob: (jobId: string) => void;
		/** Enables the delete actions (row, failed, leftovers); the page must offer the actions. */
		cleanup?: ReleaseCleanup | null;
		/** Opens the release directory in the file manager; absent, the menu has no such item. */
		onfiles?: (release: Release) => void;
		/** What its "Yenile" reloads: the page's scope; all page data when not given. */
		refreshScope?: RefreshScope;
	} = $props();
	let deleting = $state<Release | OrphanDir | null>(null);
	const deletingLabel = $derived(
		deleting ? ('id' in deleting ? releaseLabel(deleting.releaseDir) : deleting.name) : ''
	);
	const deletingDir = $derived(
		deleting ? ('id' in deleting ? (deleting.releaseDir ?? '') : deleting.path) : ''
	);
	const deletingSize = $derived(
		deleting && (!('id' in deleting) || deleting.onDisk)
			? formatBytes(deleting.bytes ?? 0)
			: m.apps_release_off_disk()
	);
	const canDelete = (r: Release): boolean =>
		cleanup !== null && r.status !== 'running' && r.releaseDir !== null && !isCurrent(r);

	const verbs = new RowActions();
	async function removeOne(): Promise<void> {
		const release = deletingLabel;
		await verbs.run('deleteRelease', { releaseDir: deletingDir }, () =>
			m.apps_release_deleted({ release })
		);
		deleting = null;
	}
	const removeFailed = () =>
		verbs.run('deleteFailedReleases', {}, (data) =>
			m.apps_release_failed_deleted({ count: Number(data.records) })
		);
	const clearCache = () =>
		verbs.run('clearCache', {}, (data) =>
			m.apps_cache_cleared({ size: formatBytes(Number(data.bytes)) })
		);
	const removeOrphans = () =>
		verbs.run('deleteOrphanDirs', {}, (data) =>
			m.apps_orphans_deleted({ count: Number(data.dirs) })
		);

	let logOf = $state<Release | null>(null);
	let rollbackTo = $state<Release | null>(null);

	const kindLabels: Record<Kind, () => string> = {
		git: m.sites_release_kind_git,
		archive: m.sites_release_kind_archive,
		rollback: m.sites_release_kind_rollback,
		restore: m.sites_release_kind_restore,
		resume: m.sites_release_kind_resume
	};
	const statusLabels: Record<Status, () => string> = {
		running: m.sites_release_status_running,
		ok: m.sites_release_status_ok,
		failed: m.sites_release_status_failed,
		rolled_back: m.sites_release_status_rolled_back,
		cancelled: m.sites_release_status_cancelled
	};
	const statusTones: Record<Status, Tone> = {
		running: 'info',
		ok: 'ok',
		failed: 'err',
		rolled_back: 'warn',
		cancelled: 'muted'
	};
	// the newest successful release that points at the live directory is the current one
	const currentId = $derived(
		releases.find((r) => r.status === 'ok' && r.releaseDir !== null && r.releaseDir === current)?.id
	);
	const isCurrent = (r: Release): boolean => r.id === currentId;
	/** Database changes of the deploys made after the one to go back to, up to the live one. */
	const changesSince = $derived(
		rollbackTo === null
			? []
			: releases.flatMap((r) =>
					r.id > rollbackTo!.id && r.dbChange && r.status !== 'running'
						? [{ id: r.id, at: r.startedAt, change: r.dbChange }]
						: []
				)
	);
	const canRollback = (r: Release): boolean =>
		r.status === 'ok' && r.kind !== 'rollback' && r.releaseDir !== null && r.releaseDir !== current;

	function duration(r: Release): string {
		const s = deploySeconds(r.startedAt, r.finishedAt);
		if (s === null) return '';
		const d = splitDuration(s);
		return d.minutes > 0
			? m.sites_duration_minutes({ minutes: d.minutes, seconds: d.seconds })
			: m.sites_duration_seconds({ seconds: d.seconds });
	}
	// the log is not in the page data: fetched when the dialog opens
	let logText = $state<{ id: number; text: string } | null>(null);
	$effect(() => {
		const r = logOf;
		if (!r) return;
		untrack(() => {
			logText = null;
			void fetchDeployLog(r.id).then((text) => {
				if (logOf?.id === r.id) logText = { id: r.id, text };
			});
		});
	});
	const logRows = $derived(
		logText && logText.id === logOf?.id
			? logText.text.split('\n').map((text, id) => ({ id, text }))
			: []
	);

	type Orphan = NonNullable<typeof cleanup>['orphans'][number];
</script>

{#snippet releasesDesc()}
	{m.sites_releases_desc()}
	{#if cleanup}
		<span data-testid="releases-disk">
			{m.apps_releases_disk_total({
				count: cleanup.dirCount,
				size: formatBytes(cleanup.dirBytes)
			})}
		</span>
		{#if cleanup.cacheBytes}
			<span data-testid="releases-cache">
				{m.apps_cache_total({ size: formatBytes(cleanup.cacheBytes) })}
			</span>
		{/if}
	{/if}
{/snippet}
{#snippet releaseTools()}
	<RefreshButton scope={refreshScope} />
	{#if cleanup && cleanup.failed.records > 0}
		<ConfirmButton
			iconComponent={Trash2Icon}
			label={m.apps_release_delete_failed()}
			title={m.apps_release_delete_failed_title()}
			description={m.apps_release_delete_failed_desc({
				count: cleanup.failed.records,
				size: formatBytes(cleanup.failed.bytes)
			})}
			confirmLabel={m.apps_release_delete_confirm()}
			onconfirm={() => removeFailed()}
		/>
	{/if}
	{#if cleanup?.cacheBytes}
		<ConfirmButton
			iconComponent={BrushCleaningIcon}
			label={m.apps_cache_clear()}
			title={m.apps_cache_clear_title()}
			description={m.apps_cache_clear_desc({ size: formatBytes(cleanup.cacheBytes) })}
			confirmLabel={m.apps_cache_clear_confirm()}
			onconfirm={() => clearCache()}
		/>
	{/if}{/snippet}
<SectionCard title={m.sites_releases_title()} description={releasesDesc} tools={releaseTools}>
	{#if releases.length === 0}
		<EmptyState
			icon={HistoryIcon}
			title={m.sites_releases_empty_title()}
			description={m.sites_releases_empty_desc()}
		/>
	{:else}
		{#snippet date(r: Release)}{formatDateTime(r.startedAt)}
			<div class="text-xs text-muted-foreground">{releaseLabel(r.releaseDir)}</div>{/snippet}
		{#snippet status(r: Release)}<div class="flex flex-wrap gap-1.5">
				<StatusBadge tone={statusTones[r.status]} text={statusLabels[r.status]()} />
				{#if isCurrent(r)}
					<span data-testid="release-current">
						<StatusBadge tone="info" text={m.sites_release_current()} />
					</span>
				{/if}
			</div>{/snippet}
		{#snippet size(r: Release)}<span data-testid="release-size">
				{#if r.onDisk}
					{formatBytes(r.bytes ?? 0)}
				{:else if r.releaseDir}
					<span class="text-muted-foreground">{m.apps_release_off_disk()}</span>
				{/if}
			</span>{/snippet}
		<RecordTable
			label={m.sites_releases_table()}
			testid="releases-table"
			items={releases}
			rowKey={(r: Release) => r.id}
			row={(r: Release) => ({
				'data-testid': 'release-row',
				'data-status': r.status,
				'data-current': isCurrent(r)
			})}
			columns={[
				{ label: m.sites_col_date(), cell: date },
				{
					label: m.sites_col_kind(),
					hideBelow: 'sm',
					text: (r: Release) =>
						r.kind === 'git' && r.actor === AUTO_DEPLOY_ACTOR
							? m.sites_release_kind_auto()
							: kindLabels[r.kind]()
				},
				{ label: m.sites_col_status(), cell: status },
				{
					label: m.sites_col_commit(),
					hideBelow: 'md',
					mono: true,
					text: (r: Release) => shortCommit(r.commit)
				},
				{ label: m.sites_col_duration(), hideBelow: 'md', text: duration },
				...(cleanup
					? [{ label: m.sites_col_size(), hideBelow: 'sm' as const, right: true, cell: size }]
					: [])
			]}
		>
			{#snippet actions(r: Release)}
				<RowMenu label={m.sites_release_menu({ date: formatDateTime(r.startedAt) })}>
					<RowMenuItem
						icon={FileTextIcon}
						label={m.sites_release_log()}
						onselect={() => (logOf = r)}
					/>
					{#if onfiles && r.onDisk}
						<RowMenuItem
							icon={FolderOpenIcon}
							label={m.apps_release_files()}
							onselect={() => onfiles(r)}
						/>
					{/if}
					{#if canRollback(r)}
						<RowMenuItem
							icon={Undo2Icon}
							label={m.sites_release_rollback()}
							onselect={() => (rollbackTo = r)}
						/>
					{/if}
					{#if canDelete(r)}
						<RowMenuItem
							icon={Trash2Icon}
							label={m.apps_release_delete()}
							danger
							onselect={() => (deleting = r)}
						/>
					{/if}
				</RowMenu>
			{/snippet}
		</RecordTable>
	{/if}
</SectionCard>

<Dialog.Root
	bind:open={
		() => logOf !== null,
		(v) => {
			if (!v) logOf = null;
		}
	}
>
	<Dialog.Content data-testid="release-log-dialog">
		<Dialog.Header>
			<Dialog.Title>{m.sites_release_log_title()}</Dialog.Title>
			<Dialog.Description>
				{logOf ? m.sites_release_log_desc({ date: formatDateTime(logOf.startedAt) }) : ''}
			</Dialog.Description>
		</Dialog.Header>
		<div class="grid min-w-0 gap-4">
			{#if logOf?.error}
				<p class="text-sm text-destructive">{m.job_error({ error: logOf.error })}</p>
				<DeployDiagnosis log={logText?.text ?? ''} error={logOf.error} />
			{/if}
			<LogView
				rows={logRows}
				label={m.job_log()}
				empty={logText === null ? m.sites_release_log_loading() : undefined}
				class={DIALOG_LOG_CLASS}
			/>
			<div class="flex justify-end">
				<Dialog.Close>
					{#snippet child({ props })}
						<Button {...props} variant="secondary" class="tap">{m.job_close()}</Button>
					{/snippet}
				</Dialog.Close>
			</div>
		</div>
	</Dialog.Content>
</Dialog.Root>

{#if cleanup && cleanup.orphans.length > 0}
	<SectionCard
		title={m.apps_orphans_title()}
		description={m.apps_orphans_desc()}
		data-testid="orphan-dirs"
	>
		{#snippet tools()}
			<RefreshButton scope={refreshScope} />
			<ConfirmButton
				iconComponent={Trash2Icon}
				label={m.apps_orphans_delete_all()}
				title={m.apps_orphans_delete_all_title()}
				description={m.apps_orphans_delete_all_desc({
					count: cleanup.orphans.length,
					size: formatBytes(cleanup.orphans.reduce((a, d) => a + (d.bytes ?? 0), 0))
				})}
				confirmLabel={m.apps_release_delete_confirm()}
				onconfirm={() => removeOrphans()}
			/>
		{/snippet}

		<RecordTable
			label={m.apps_orphans_title()}
			items={cleanup.orphans}
			rowKey={(d: Orphan) => d.path}
			row={(d: Orphan) => ({ 'data-testid': 'orphan-row', 'data-name': d.name })}
			columns={[
				{
					label: m.files_col_name(),
					main: true,
					mono: true,
					wrap: true,
					text: (d: Orphan) => d.name
				},
				{
					label: m.files_col_modified(),
					hideBelow: 'sm',
					text: (d: Orphan) => formatDateTime(d.mtime)
				},
				{ label: m.sites_col_size(), right: true, text: (d: Orphan) => formatBytes(d.bytes ?? 0) }
			]}
		>
			{#snippet actions(d: Orphan)}
				<DangerIconButton
					label={m.apps_orphan_delete({ name: d.name })}
					onclick={() => (deleting = d)}
				/>
			{/snippet}
		</RecordTable>
	</SectionCard>
{/if}

<ConfirmButton
	bind:open={
		() => deleting !== null,
		(v) => {
			if (!v) deleting = null;
		}
	}
	trigger={false}
	label={m.apps_release_delete()}
	title={m.apps_release_delete_title({ release: deletingLabel })}
	description={m.apps_release_delete_desc({ release: deletingLabel, size: deletingSize })}
	confirmLabel={m.apps_release_delete_confirm()}
	onconfirm={removeOne}
/>

{#if rollbackTo}
	<FormDialog
		bind:open={
			() => rollbackTo !== null,
			(v) => {
				if (!v) rollbackTo = null;
			}
		}
		title={rollbackTitle}
		description={rollbackDescription(releaseLabel(rollbackTo.releaseDir))}
		action={act('rollback')}
		fields={{ releaseDir: rollbackTo.releaseDir ?? '' }}
		submitLabel={m.sites_rollback_submit()}
		onsuccess={(data: Record<string, unknown>) => onjob(String(data.jobId))}
	>
		{#if changesSince.length > 0}<DbChangeNotice changes={changesSince} />{/if}
	</FormDialog>
{/if}
