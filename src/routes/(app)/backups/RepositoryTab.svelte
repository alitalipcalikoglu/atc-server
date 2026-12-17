<script lang="ts">
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import HardDriveIcon from '@lucide/svelte/icons/hard-drive';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import PlayIcon from '@lucide/svelte/icons/play';
	import PlugZapIcon from '@lucide/svelte/icons/plug-zap';
	import ShieldCheckIcon from '@lucide/svelte/icons/shield-check';
	import UnplugIcon from '@lucide/svelte/icons/unplug';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import WarnAlert from '#lib/components/app/WarnAlert.svelte';
	import { actionUrl } from '#lib/action-url.js';
	import type { ActiveBackup } from '#lib/backups.js';
	import { repoDisk, runState } from '#lib/backup-labels.js';
	import { formatBytes, formatDateTime } from '#lib/format.js';
	import { href } from '#lib/href.js';
	import type { BackupData, RepoView } from '#lib/server/backup-view.js';
	import * as m from '#lib/paraglide/messages.js';
	import ToastForm from './ToastForm.svelte';

	let { data, active = $bindable(null) }: { data: BackupData; active: ActiveBackup } = $props();

	const act = (name: string): string => actionUrl(page.url.search, name);
	const toOverview = $derived(href('/backups'));
</script>

{#snippet nameCell(r: RepoView)}
	<div class="flex flex-wrap items-baseline gap-x-2">
		<span class="font-medium break-words">{r.name}</span>
		{#if r.isDefault}
			<StatusBadge tone="muted" text={m.backup_default_badge()} />
		{/if}
		{#if r.stats}
			<span class="text-sm text-muted-foreground" data-testid="repo-size">
				{m.backup_repo_size({
					size: formatBytes(r.stats.size),
					snapshots: r.stats.snapshots
				})}
			</span>
		{/if}
	</div>
	<code class="text-sm break-all text-muted-foreground">{r.target}</code>
	<div class="pt-1 sm:hidden">{@render lastCell(r)}</div>
{/snippet}

{#snippet lastCell(r: RepoView)}
	{#if r.last}
		<div class="flex flex-col items-start gap-1">
			<StatusBadge {...runState(r.last)} />
			<span class="text-sm text-muted-foreground">{formatDateTime(r.last.startedAt)}</span>
		</div>
	{:else}
		<span class="text-sm text-muted-foreground">{m.backup_stat_never()}</span>
	{/if}
{/snippet}

{#snippet scheduledCell(r: RepoView)}
	<ToastForm
		action={act('repoSchedule')}
		fields={{ repo: r.id, value: String(!r.scheduled) }}
		onsuccess={(saved: Record<string, unknown>) =>
			toast.success(
				saved.value
					? m.backup_repo_scheduled_on({ name: r.name })
					: m.backup_repo_scheduled_off({ name: r.name })
			)}
	>
		{#snippet children({ busy, submit }: { busy: boolean; submit: () => void })}
			<Switch
				bind:checked={() => r.scheduled, () => submit()}
				disabled={busy}
				aria-label={m.backup_repo_scheduled_label({ name: r.name })}
			/>
		{/snippet}
	</ToastForm>
{/snippet}

{#if !data.installed}
	<WarnAlert title={m.backup_repo_needs_restic()} testid="repo-needs-restic">
		<a class="underline underline-offset-4" href={toOverview}>
			{m.backup_repo_needs_restic_link()}
		</a>
	</WarnAlert>
{/if}

<SectionCard title={m.backup_repos_title()} description={m.backup_repos_desc()}>
	{#snippet tools()}
		{#if data.installed}
			<AddButton label={m.backup_connect()} onclick={() => (active = { kind: 'connect' })} />
		{/if}
	{/snippet}

	{#if data.repos.length === 0}
		<EmptyState
			icon={HardDriveIcon}
			title={m.backup_repo_empty_title()}
			description={m.backup_repo_empty_desc()}
		/>
	{:else}
		<RecordTable
			label={m.backup_repos_title()}
			testid="repos-table"
			items={data.repos}
			rowKey={(r: RepoView) => r.id}
			row={(r: RepoView) => ({ 'data-testid': 'repo-row', 'data-name': r.name })}
			columns={[
				{ label: m.backup_col_repo(), main: true, wrap: true, cell: nameCell },
				{
					label: m.backup_col_disk(),
					hideBelow: 'lg',
					text: repoDisk
				},
				{ label: m.backup_stat_last(), hideBelow: 'sm', cell: lastCell },
				{ label: m.backup_col_scheduled(), cell: scheduledCell }
			]}
		>
			{#snippet actions(r: RepoView)}
				<ToastForm
					action={act('test')}
					fields={{ repo: r.id }}
					onsuccess={() => toast.success(m.backup_repo_test_ok({ name: r.name }))}
				>
					{#snippet children({ busy, submit }: { busy: boolean; submit: () => void })}
						<RowMenu label={m.backup_repo_menu({ name: r.name })} disabled={busy}>
							<RowMenuItem icon={PlugZapIcon} label={m.backup_repo_test()} onselect={submit} />
							{#if data.installed}
								<RowMenuItem
									icon={PlayIcon}
									label={m.backup_run()}
									onselect={() => (active = { kind: 'run', repo: r.id })}
								/>
								<RowMenuItem
									icon={ShieldCheckIcon}
									label={m.backup_check()}
									onselect={() => (active = { kind: 'check', repo: r.id })}
								/>
							{/if}
							<RowMenuItem
								icon={PencilIcon}
								label={m.backup_repo_rename()}
								onselect={() => (active = { kind: 'renameRepo', repo: r.id, name: r.name })}
							/>
							{#if !r.isDefault}
								<RowMenuItem
									icon={UnplugIcon}
									label={m.backup_repo_remove()}
									danger
									onselect={() =>
										(active = {
											kind: 'remove',
											repo: r.id,
											name: r.name,
											target: r.target,
											local: r.kind === 'local'
										})}
								/>
							{/if}
						</RowMenu>
					{/snippet}
				</ToastForm>
			{/snippet}
		</RecordTable>
	{/if}
</SectionCard>
