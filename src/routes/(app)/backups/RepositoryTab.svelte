<script lang="ts">
	import { sizeLabel } from '#lib/size-label.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import HardDriveIcon from '@lucide/svelte/icons/hard-drive';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import PlayIcon from '@lucide/svelte/icons/play';
	import LockOpenIcon from '@lucide/svelte/icons/lock-open';
	import PlugZapIcon from '@lucide/svelte/icons/plug-zap';
	import ShieldCheckIcon from '@lucide/svelte/icons/shield-check';
	import UnplugIcon from '@lucide/svelte/icons/unplug';
	import WrenchIcon from '@lucide/svelte/icons/wrench';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import type { ActiveBackup } from '#lib/backups.js';
	import { repoDisk, runState } from '#lib/backup-labels.js';
	import { formatDateTime } from '#lib/format.js';
	import { href } from '#lib/href.js';
	import type { BackupData, RepoView } from '#lib/server/backup/backup-view.js';
	import * as m from '#lib/paraglide/messages.js';
	import SwitchControl from '#lib/components/app/SwitchControl.svelte';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import Muted from '#lib/components/app/Muted.svelte';

	let { data, active = $bindable(null) }: { data: BackupData; active: ActiveBackup } = $props();

	const verbs = new RowActions();
	const test = (r: RepoView) =>
		verbs.run('test', { repo: r.id }, () => m.backup_repo_test_ok({ name: r.name }), {
			key: r.id
		});
	const unlock = (r: RepoView) =>
		verbs.run('unlock', { repo: r.id }, () => m.backup_repo_unlock_ok({ name: r.name }), {
			key: r.id
		});
	const toOverview = $derived(href('/backups'));
</script>

{#snippet nameCell(r: RepoView)}
	<div class="flex flex-wrap items-baseline gap-x-2">
		<span class="font-medium break-words">{r.name}</span>
		{#if r.isDefault}
			<StatusBadge tone="muted" text={m.backup_default_badge()} />
		{/if}
		{#if r.undeletable === 'yes'}
			<StatusBadge tone="ok" text={m.backup_undeletable_badge()} />
		{:else if r.undeletable === 'lost'}
			<StatusBadge tone="err" text={m.backup_undeletable_lost()} />
		{/if}
		{#if r.stats}
			<Muted as="span" data-testid="repo-size">
				{m.backup_repo_size({
					size: sizeLabel(r.stats.size, r.stats.partial),
					snapshots: r.stats.snapshots
				})}
			</Muted>
		{/if}
	</div>
	<code class="text-sm wrap-anywhere text-muted-foreground">{r.target}</code>
	<div class="pt-1 sm:hidden">{@render lastCell(r)}</div>
{/snippet}

{#snippet lastCell(r: RepoView)}
	{#if r.last}
		<div class="flex flex-col items-start gap-1" data-testid="repo-last" data-run={r.last.id}>
			<StatusBadge {...runState(r.last)} />
			<Muted as="span">{formatDateTime(r.last.startedAt)}</Muted>
		</div>
	{:else}
		<Muted as="span">{m.backup_stat_never()}</Muted>
	{/if}
{/snippet}

{#snippet scheduledCell(r: RepoView)}
	<SwitchControl
		checked={r.scheduled}
		label={m.backup_repo_scheduled_label({ name: r.name })}
		live={{
			action: 'repoSchedule',
			fields: (on) => ({ repo: r.id, value: String(on) }),
			done: (on) =>
				on
					? m.backup_repo_scheduled_on({ name: r.name })
					: m.backup_repo_scheduled_off({ name: r.name })
		}}
	/>
{/snippet}

{#if !data.installed && !data.unread}
	<Notice tone="warn" title={m.backup_repo_needs_restic()} testid="repo-needs-restic">
		<a class="underline underline-offset-4" href={toOverview}>
			{m.backup_repo_needs_restic_link()}
		</a>
	</Notice>
{/if}

{#if data.repos.some((r) => r.undeletable === 'lost')}
	<Notice tone="err" title={m.home_backup_deletable()} testid="repo-deletable">
		{m.backup_undeletable_lost_desc()}
	</Notice>
{/if}

<Muted>
	{m.backup_repos_service()}
	<a class="underline underline-offset-4" href={href('/backups?tab=service')}>
		{m.backup_repos_service_link()}
	</a>
</Muted>

<SectionCard title={m.backup_repos_title()} description={m.backup_repos_desc()}>
	{#snippet tools()}
		<RefreshButton scope="backups" />
		{#if data.installed}
			<AddButton label={m.backup_connect()} onclick={() => (active = { kind: 'connect' })} />
		{/if}
	{/snippet}

	<RecordTable
		label={m.backup_repos_title()}
		testid="repos-table"
		items={data.repos}
		empty={{
			icon: HardDriveIcon,
			title: m.backup_repo_empty_title(),
			description: m.backup_repo_empty_desc()
		}}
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
			<RowMenu label={m.backup_repo_menu({ name: r.name })} disabled={verbs.busy(r.id)}>
				<RowMenuItem
					icon={PlugZapIcon}
					label={m.backup_repo_test()}
					onselect={() => void test(r)}
				/>
				<RowMenuItem
					icon={LockOpenIcon}
					label={m.backup_repo_unlock()}
					onselect={() => void unlock(r)}
				/>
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
					{#if r.undeletable === 'no'}
						<RowMenuItem
							icon={WrenchIcon}
							label={m.backup_repair()}
							onselect={() => (active = { kind: 'repair', repo: r.id, name: r.name })}
						/>
					{/if}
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
	</RecordTable>
</SectionCard>
