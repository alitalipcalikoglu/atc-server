<script lang="ts">
	import { resolve } from '$app/paths';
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
		runKindLabel,
		statusLabels,
		triggerLabels
	} from '#lib/backup-labels.js';
	import { formatBytes, formatDateTime } from '#lib/format.js';
	import type { ResolvablePath } from '#lib/paths.js';
	import type { BackupData } from '#lib/server/backup-view.js';
	import * as m from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import ShieldCheckIcon from '@lucide/svelte/icons/shield-check';
	import PlayIcon from '@lucide/svelte/icons/play';
	import ListHeader from '#lib/components/app/ListHeader.svelte';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import type { ActionOutcome } from '#lib/services.js';
	import { actionUrl } from '#lib/action-url.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import EraserIcon from '@lucide/svelte/icons/eraser';
	import { toast } from 'svelte-sonner';
	import { page } from '$app/state';
	import RecordTable from '#lib/components/app/RecordTable.svelte';

	let { data, active = $bindable(null) }: { data: BackupData; active: ActiveBackup } = $props();
	const ready = $derived(data.installed && data.repo !== null);

	const names = $derived(Object.fromEntries(data.databases.map((d) => [d.id, d.name])));
	// the newest file run stands for "the last backup"; check/forget/restore rows are history
	const last = $derived(data.lastFiles);
	const toRepository = $derived(resolve(localizeHref('/backups?tab=repository') as ResolvablePath));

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
	{#if r.error}
		<span class="text-sm break-words text-destructive">{r.error}</span>
	{/if}
{/snippet}

{#snippet statusCell(r: Run)}
	<StatusBadge tone={runTone(r.status)} text={statusLabels[r.status]()} />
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
	<Card.Root data-testid="restic-missing">
		<Card.Header>
			<Card.Title><h2>{m.backup_install_title()}</h2></Card.Title>
			<Card.Description>{m.backup_install_desc()}</Card.Description>
		</Card.Header>
		<Card.Content>
			<Button class="tap" onclick={() => (active = { kind: 'install' })}>
				{m.backup_install()}
			</Button>
		</Card.Content>
	</Card.Root>
{:else if !data.repo}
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
			value={data.stats ? formatBytes(data.stats.size) : m.backup_stat_unknown()}
			hint={data.stats
				? m.backup_stat_repo_hint_measured({
						snapshots: data.stats.snapshots,
						kind: repoKindLabels[data.repo.kind](),
						target: data.repo.target,
						time: formatDateTime(data.stats.at)
					})
				: m.backup_stat_repo_hint({
						snapshots: 0,
						kind: repoKindLabels[data.repo.kind](),
						target: data.repo.target
					})}
		/>
	</CardGrid>

	<Card.Root>
		<ListHeader title={m.backup_runs_title()} description={m.backup_runs_desc()}>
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
		</ListHeader>
		<Card.Content>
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
		</Card.Content>
	</Card.Root>
{/if}
