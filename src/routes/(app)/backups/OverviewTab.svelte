<script lang="ts">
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
	import { runTone } from '#lib/backups.js';
	import {
		durationLabel,
		repoKindLabels,
		runErrorLabel,
		runKindLabel,
		runState,
		statusLabels,
		triggerLabels
	} from '#lib/backup-labels.js';
	import { formatBytes, formatDateTime } from '#lib/format.js';
	import type { BackupData } from '#lib/server/backup-view.js';
	import * as m from '#lib/paraglide/messages.js';
	import ShieldCheckIcon from '@lucide/svelte/icons/shield-check';
	import PlayIcon from '@lucide/svelte/icons/play';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import type { ActionOutcome } from '#lib/services.js';
	import { actionUrl } from '#lib/action-url.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import EraserIcon from '@lucide/svelte/icons/eraser';
	import { toast } from 'svelte-sonner';
	import { page } from '$app/state';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { href } from '#lib/href.js';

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
	<span class="text-sm text-muted-foreground">{formatDateTime(r.startedAt)}</span>
	<span class="text-sm text-muted-foreground md:hidden">
		{m.backup_run_meta({
			trigger: triggerLabels[r.trigger](),
			duration: durationLabel(r.seconds)
		})}
	</span>
	{#if r.repo && data.repos.length > 1}
		<span class="text-sm break-words text-muted-foreground md:hidden">{r.repo}</span>
	{/if}
	{#if r.error}
		<span class="text-sm break-words text-destructive">{runErrorLabel(r.error)}</span>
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

{#if !data.installed}
	<SectionCard
		title={m.backup_install_title()}
		description={m.backup_install_desc()}
		data-testid="restic-missing"
	>
		<Button class="tap" onclick={() => (active = { kind: 'install' })}>
			{m.backup_install()}
		</Button>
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
					<Button href={toRepository} variant="secondary" class="tap">
						{m.backup_no_repo_go()}
					</Button>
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
		/>
		<StatTile
			label={m.backup_stat_next()}
			value={data.plan.enabled && data.nextRuns[0]
				? formatDateTime(data.nextRuns[0])
				: m.backup_stat_off()}
			hint={data.plan.enabled ? data.plan.cron : m.backup_stat_off_hint()}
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
							kind: repoKindLabels[only.kind](),
							target: only.target,
							time: formatDateTime(only.stats.at)
						})
					: m.backup_stat_repo_hint({
							kind: repoKindLabels[only.kind](),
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
					action={actionUrl(page.url.search, 'clearRuns')}
					iconComponent={EraserIcon}
					label={m.backup_runs_clear()}
					title={m.backup_runs_clear_title()}
					description={m.backup_runs_clear_desc({ count: data.runsClearable })}
					confirmLabel={m.backup_runs_clear_confirm()}
					onresult={(r: ActionOutcome) => {
						if (r.type === 'success' && r.data?.ok)
							toast.success(m.backup_runs_cleared({ count: Number(r.data.deleted ?? 0) }));
						else if (r.type === 'success' && typeof r.data?.error === 'string')
							toast.error(r.data.error);
					}}
				/>
			{/if}
		{/snippet}

		{#if data.runs.length === 0}
			<EmptyState
				icon={ArchiveIcon}
				title={m.backup_runs_empty_title()}
				description={m.backup_runs_empty_desc()}
			/>
		{:else}
			<RecordTable
				label={m.backup_runs_table()}
				testid="runs-table"
				items={data.runs}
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
				{/snippet}
			</RecordTable>
		{/if}
	</SectionCard>
{/if}
