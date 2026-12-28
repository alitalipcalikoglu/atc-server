<script lang="ts">
	import { mayChange } from '#lib/may-change.js';
	import Notice from '#lib/components/app/Notice.svelte';
	import ArchiveIcon from '@lucide/svelte/icons/archive';
	import HardDriveIcon from '@lucide/svelte/icons/hard-drive';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import StatTile from '#lib/components/app/StatTile.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import type { ActiveBackup } from '#lib/backups.js';
	import { isBackupRun, runTone } from '#lib/backups.js';
	import {
		durationLabel,
		repoDisk,
		runErrorLabel,
		runKindLabel,
		runState,
		statusLabels,
		triggerLabels
	} from '#lib/backup-labels.js';
	import { formatBytes, formatDateTime } from '#lib/format.js';
	import type { BackupData } from '#lib/server/backup/backup-view.js';
	import { scheduleText } from '#lib/cron-text.js';
	import * as m from '#lib/paraglide/messages.js';
	import ShieldCheckIcon from '@lucide/svelte/icons/shield-check';
	import TriangleAlertIcon from '@lucide/svelte/icons/triangle-alert';
	import PlayIcon from '@lucide/svelte/icons/play';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import { act } from '#lib/action-url.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import EraserIcon from '@lucide/svelte/icons/eraser';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { href } from '#lib/href.js';
	import Muted from '#lib/components/app/Muted.svelte';

	let { data, active = $bindable(null) }: { data: BackupData; active: ActiveBackup } = $props();
	const ready = $derived(data.installed && data.repos.length > 0);

	const names = $derived(Object.fromEntries(data.databases.map((d) => [d.id, d.name])));
	// the newest file run stands for "the last backup"; check/forget/restore rows are history
	const last = $derived(data.lastFiles);
	// one repository is described in full; several are added up, the Repository tab has each of them
	const only = $derived(data.repos.length === 1 ? data.repos[0] : undefined);
	const measured = $derived(data.repos.flatMap((r) => (r.stats ? [r.stats] : [])));
	const total = $derived({
		size: measured.reduce((sum, s) => sum + s.size, 0),
		snapshots: measured.reduce((sum, s) => sum + s.snapshots, 0)
	});
	const toRepository = $derived(href('/backups?tab=repository'));

	type Run = BackupData['runs'][number];
</script>

{#snippet runCell(r: Run)}
	<span class="font-medium break-words">{runKindLabel(r.kind, names)}</span>
	<Muted as="span">{formatDateTime(r.startedAt)}</Muted>
	<span class="text-sm text-muted-foreground md:hidden">
		{m.backup_run_meta({
			trigger: triggerLabels[r.trigger](),
			duration: durationLabel(r.seconds)
		})}
	</span>
	{#if r.repo && data.repos.length > 1}
		<span class="text-sm break-words text-muted-foreground md:hidden">{r.repo}</span>
	{/if}
	{#if isBackupRun(r.kind) && r.finishedAt}
		<Muted as="span">
			{m.backup_run_window({
				from: formatDateTime(r.startedAt),
				to: formatDateTime(r.finishedAt)
			})}
		</Muted>
	{/if}
	{#if r.error}
		<span class="text-sm break-words text-destructive">
			{isBackupRun(r.kind) ? m.backup_run_failed_parts({ parts: r.error }) : runErrorLabel(r.error)}
		</span>
	{/if}
{/snippet}

{#snippet repoCell(r: Run)}
	<span class="block max-w-40 truncate" title={r.repo}>{r.repo || '-'}</span>
{/snippet}

{#snippet statusCell(r: Run)}
	<StatusBadge {...runState(r)} />
{/snippet}

{#snippet triggerCell(r: Run)}
	<StatusBadge tone="muted" text={triggerLabels[r.trigger]()} icon={false} />
{/snippet}

{#snippet snapshotCell(r: Run)}
	{#if r.snapshotId}<code class="text-sm">
			{r.snapshotId.slice(0, 8)}
		</code>{:else}-{/if}
{/snippet}

{#snippet whyButton()}
	<HeaderIconButton
		label={m.backup_last_why()}
		icon={TriangleAlertIcon}
		onclick={() => last && (active = { kind: 'run-log', runId: last.id })}
		testid="last-backup-why"
	/>
{/snippet}

{#if data.allHere}
	<Notice tone="warn" title={m.backup_all_here_title()} testid="backups-all-here">
		{m.backup_all_here_desc()}
		<a class="underline underline-offset-4" href={href('/backups?tab=repository')}>
			{m.backup_all_here_link()}
		</a>
	</Notice>
{/if}

{#if data.pendingRestore}
	{@const pending = data.pendingRestore}
	<Notice tone="err" title={m.restore_pending_title()} testid="restore-pending">
		{m.restore_pending_desc()}
		<ul class="mt-1 list-disc pl-5">
			{#each pending.steps as step, i (i)}
				<li class="wrap-anywhere">{step}</li>
			{/each}
		</ul>
		{#if mayChange()}
			<div class="mt-2">
				<Button
					variant="outline"
					size="sm"
					class="tap"
					onclick={() => (active = { kind: 'dropRestore', steps: pending.steps })}
				>
					{m.restore_pending_drop()}
				</Button>
			</div>
		{/if}
	</Notice>
{/if}

{#if data.awayStale.length > 0}
	<Notice tone="warn" title={m.backup_away_stale_title()} testid="backups-away-stale">
		{m.backup_away_stale_desc()}
		<ul class="mt-1 list-disc pl-5">
			{#each data.awayStale as r (r.name)}
				<li>
					{r.lastGoodAt
						? m.backup_away_stale_item({ name: r.name, time: formatDateTime(r.lastGoodAt) })
						: m.backup_away_stale_never({ name: r.name })}
				</li>
			{/each}
		</ul>
		<a class="underline underline-offset-4" href={href('/backups?tab=repository')}>
			{m.backup_all_here_link()}
		</a>
	</Notice>
{/if}

{#if !data.installed && !data.unread}
	<SectionCard
		title={m.backup_install_title()}
		description={m.backup_install_desc()}
		data-testid="restic-missing"
	>
		{#if mayChange()}
			<Button class="tap" onclick={() => (active = { kind: 'install' })}>
				{m.backup_install()}
			</Button>
		{/if}
	</SectionCard>
{:else if data.repos.length === 0}
	<Card.Root data-testid="no-repo">
		<Card.Content>
			<EmptyState
				icon={HardDriveIcon}
				title={m.backup_no_repo_title()}
				description={m.backup_no_repo_desc()}
			>
				{#snippet action()}
					{#if mayChange()}
						<Button href={toRepository} variant="secondary" class="tap">
							{m.backup_no_repo_go()}
						</Button>
					{/if}
				{/snippet}
			</EmptyState>
		</Card.Content>
	</Card.Root>
{:else}
	<CardGrid cols={3}>
		<StatTile
			label={m.backup_stat_last()}
			value={last ? statusLabels[last.status]() : m.backup_stat_never()}
			hint={last ? formatDateTime(last.startedAt) : undefined}
			tone={last ? runTone(last.status) : 'muted'}
			action={last && ['warning', 'partial', 'failed'].includes(last.status)
				? whyButton
				: undefined}
		/>
		<StatTile
			label={m.backup_stat_next()}
			value={data.plan.enabled && data.nextRuns[0]
				? formatDateTime(data.nextRuns[0])
				: m.backup_stat_off()}
			hint={data.plan.enabled ? scheduleText(data.plan.cron) : m.backup_stat_off_hint()}
		/>
		<StatTile
			label={m.backup_stat_repo()}
			value={measured.length
				? formatBytes(total.size)
				: data.pending
					? m.backup_stat_measuring()
					: m.backup_stat_unknown()}
			hint={only
				? only.stats
					? m.backup_stat_repo_hint_measured({
							snapshots: only.stats.snapshots,
							kind: repoDisk(only),
							target: only.target,
							time: formatDateTime(only.stats.at)
						})
					: m.backup_stat_repo_hint({
							kind: repoDisk(only),
							target: only.target
						})
				: m.backup_stat_repos_hint({ repos: data.repos.length, snapshots: total.snapshots })}
		/>
	</CardGrid>

	<SectionCard title={m.backup_runs_title()} description={m.backup_runs_desc()}>
		{#snippet tools()}
			<RefreshButton scope="backups" />
			{#if ready}
				<HeaderIconButton
					label={m.backup_run()}
					icon={PlayIcon}
					onclick={() => (active = { kind: 'run' })}
				/>
				<HeaderIconButton
					label={m.backup_check()}
					icon={ShieldCheckIcon}
					onclick={() => (active = { kind: 'check' })}
				/>
			{/if}
			{#if data.runs.length > 0}
				<ConfirmForm
					action={act('clearRuns')}
					iconComponent={EraserIcon}
					label={m.backup_runs_clear()}
					title={m.backup_runs_clear_title()}
					description={m.backup_runs_clear_desc({ count: data.runsClearable })}
					confirmLabel={m.backup_runs_clear_confirm()}
					done={(data: Record<string, unknown>) =>
						m.backup_runs_cleared({ count: Number(data.deleted ?? 0) })}
				/>
			{/if}
		{/snippet}

		<RecordTable
			label={m.backup_runs_table()}
			testid="runs-table"
			items={data.runs}
			empty={{
				icon: ArchiveIcon,
				title: m.backup_runs_empty_title(),
				description: m.backup_runs_empty_desc()
			}}
			rowKey={(r: Run) => r.id}
			row={(r: Run) => ({
				'data-testid': 'run-row',
				'data-kind': r.kind,
				'data-status': r.status
			})}
			columns={[
				{ label: m.backup_col_run(), main: true, wrap: true, cell: runCell },
				...(data.repos.length > 1
					? [{ label: m.backup_col_repo(), hideBelow: 'md' as const, cell: repoCell }]
					: []),
				{ label: m.backup_col_status(), cell: statusCell },
				{ label: m.backup_col_trigger(), hideBelow: 'md', cell: triggerCell },
				{
					label: m.backup_col_duration(),
					hideBelow: 'md',
					text: (r: Run) => durationLabel(r.seconds)
				},
				{
					label: m.backup_col_size(),
					hideBelow: 'lg',
					text: (r: Run) => (r.bytes > 0 ? formatBytes(r.bytes) : '-')
				},
				{ label: m.backup_col_snapshot(), hideBelow: 'lg', cell: snapshotCell }
			]}
		>
			{#snippet actions(r: Run)}
				{#if mayChange()}
					<Button
						variant="outline"
						class="tap"
						aria-label={m.backup_run_details_label({
							kind: runKindLabel(r.kind, names),
							time: formatDateTime(r.startedAt)
						})}
						onclick={() => (active = { kind: 'run-log', runId: r.id })}
					>
						{m.backup_run_details()}
					</Button>
				{/if}
			{/snippet}
		</RecordTable>
	</SectionCard>
{/if}
