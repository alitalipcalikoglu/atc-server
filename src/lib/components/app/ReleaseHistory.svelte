<script lang="ts">
	import type {
		OrphanDir,
		Release,
		ReleaseCleanup,
		ReleaseKind,
		ReleaseStatus
	} from '#lib/releases.js';
	import ReleaseDialogs from '#lib/components/app/ReleaseDialogs.svelte';
	import ReleaseOrphans from '#lib/components/app/ReleaseOrphans.svelte';
	import { sizeLabel } from '#lib/size-label.js';
	import type { RefreshScope } from '#lib/refresh.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import { AUTO_DEPLOY_ACTOR } from '#lib/apps.js';
	import FileTextIcon from '@lucide/svelte/icons/file-text';
	import FolderOpenIcon from '@lucide/svelte/icons/folder-open';
	import HistoryIcon from '@lucide/svelte/icons/history';
	import EraserIcon from '@lucide/svelte/icons/eraser';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import Undo2Icon from '@lucide/svelte/icons/undo-2';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import type { Tone } from '#lib/components/app/tone.js';
	import { formatBytes, formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import { deploySeconds, releaseLabel, shortCommit, splitDuration } from '#lib/sites.js';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { RowActions } from '#lib/row-actions.svelte.js';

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
	const canDelete = (r: Release): boolean =>
		cleanup !== null && r.status !== 'running' && r.releaseDir !== null && !isCurrent(r);

	const verbs = new RowActions();
	const removeFailed = () =>
		verbs.run('deleteFailedReleases', {}, (data) =>
			m.apps_release_failed_deleted({ count: Number(data.records) })
		);
	const clearCache = () =>
		verbs.run('clearCache', {}, (data) =>
			m.apps_cache_cleared({ size: formatBytes(Number(data.bytes)) })
		);

	let logOf = $state<Release | null>(null);
	let rollbackTo = $state<Release | null>(null);

	const kindLabels: Record<ReleaseKind, () => string> = {
		git: m.sites_release_kind_git,
		archive: m.sites_release_kind_archive,
		rollback: m.sites_release_kind_rollback,
		restore: m.sites_release_kind_restore,
		resume: m.sites_release_kind_resume
	};
	const statusLabels: Record<ReleaseStatus, () => string> = {
		running: m.sites_release_status_running,
		ok: m.sites_release_status_ok,
		failed: m.sites_release_status_failed,
		rolled_back: m.sites_release_status_rolled_back,
		cancelled: m.sites_release_status_cancelled
	};
	const statusTones: Record<ReleaseStatus, Tone> = {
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
	const canRollback = (r: Release): boolean =>
		r.status === 'ok' &&
		r.kind !== 'rollback' &&
		r.releaseDir !== null &&
		r.releaseDir !== current &&
		(r.onDisk !== false || cleanup !== null);

	function duration(r: Release): string {
		const s = deploySeconds(r.startedAt, r.finishedAt);
		if (s === null) return '';
		const d = splitDuration(s);
		return d.minutes > 0
			? m.sites_duration_minutes({ minutes: d.minutes, seconds: d.seconds })
			: m.sites_duration_seconds({ seconds: d.seconds });
	}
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
			iconComponent={EraserIcon}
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
					{sizeLabel(r.bytes, r.partial)}
				{:else if r.onDisk === false && r.releaseDir}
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

<ReleaseDialogs
	{releases}
	bind:logOf
	bind:rollbackTo
	bind:deleting
	{rollbackTitle}
	{rollbackDescription}
	{onjob}
/>

{#if cleanup && cleanup.orphans.length > 0}
	<ReleaseOrphans orphans={cleanup.orphans} bind:deleting {refreshScope} />
{/if}
