<script lang="ts">
	// What of this server is in no backup, with the way to put each into the plan or to say that it
	// may stay out.
	import EyeOffIcon from '@lucide/svelte/icons/eye-off';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import EyeIcon from '@lucide/svelte/icons/eye';
	import ShieldCheckIcon from '@lucide/svelte/icons/shield-check';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import RowIconButton from '#lib/components/app/RowIconButton.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { gapWarns, type BackupGap } from '#lib/backups.js';
	import type { BackupData } from '#lib/server/backup/backup-view.js';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import { shortList } from '#lib/short-list.js';
	import * as m from '#lib/paraglide/messages.js';

	let { data }: { data: BackupData } = $props();

	const verbs = new RowActions();
	const parts: Record<string, () => string> = {
		includeApps: m.backup_src_apps,
		includeSites: m.backup_src_sites,
		includeDatabases: m.backup_src_databases,
		includeDocker: m.backup_src_docker
	};
	const nameOf = (g: BackupGap): string =>
		g.kind === 'off' ? (parts[g.name]?.() ?? g.name) : g.name;
	const why: Record<BackupGap['kind'], (g: BackupGap) => string> = {
		disk: () => m.backup_gap_disk(),
		bind: (g) => m.backup_gap_bind({ owners: shortList(g.owners) }),
		off: (g) => m.backup_gap_off({ names: shortList(g.owners) }),
		container: (g) => m.backup_gap_container({ paths: shortList(g.paths) }),
		unseen: (g) => m.backup_gap_unseen({ owners: shortList(g.owners) }),
		nameless: (g) => m.backup_gap_nameless({ owners: shortList(g.owners) }),
		volume: () => m.backup_gap_volume(),
		folder: () => m.backup_gap_folder()
	};

	const add = (g: BackupGap): void =>
		void verbs.run('gapAdd', { id: g.id }, () => m.backup_gap_added({ name: nameOf(g) }), {
			key: g.id
		});
	const accept = (g: BackupGap): void =>
		void verbs.run(
			'gapAccept',
			{ id: g.id, value: String(!g.accepted) },
			() =>
				g.accepted
					? m.backup_gap_unaccepted({ name: nameOf(g) })
					: (g.kind === 'unseen' ? m.backup_gap_muted : m.backup_gap_accepted)({ name: nameOf(g) }),
			{ key: g.id }
		);
</script>

{#snippet whatCell(g: BackupGap)}
	<span class="font-medium wrap-anywhere">{nameOf(g)}</span>
	<Muted as="span">{why[g.kind](g)}</Muted>
	<span class="sm:hidden">{@render stateCell(g)}</span>
{/snippet}

{#snippet stateCell(g: BackupGap)}
	{#if g.accepted}
		<StatusBadge
			tone="muted"
			text={g.kind === 'unseen' ? m.backup_gap_state_muted() : m.backup_gap_state_accepted()}
		/>
	{:else if gapWarns(g)}
		<StatusBadge tone="warn" text={m.backup_gap_state_warns()} />
	{:else}
		<StatusBadge tone="info" text={m.backup_gap_state_info()} />
	{/if}
{/snippet}

<SectionCard title={m.backup_gaps_title()} description={m.backup_gaps_desc()}>
	{#snippet tools()}
		<RefreshButton scope="backups" />
	{/snippet}
	{#if data.gaps === null}
		<EmptyState title={m.backup_gaps_unread()} description={m.backup_gaps_unread_desc()} />
	{:else}
		<RecordTable
			label={m.backup_gaps_title()}
			testid="gaps-table"
			items={data.gaps}
			empty={{
				icon: ShieldCheckIcon,
				title: m.backup_gaps_empty(),
				description: m.backup_gaps_empty_desc()
			}}
			rowKey={(g: BackupGap) => g.id}
			row={(g: BackupGap) => ({
				'data-testid': 'gap-row',
				'data-gap': g.id,
				'data-accepted': g.accepted
			})}
			columns={[
				{ label: m.backup_gap_col_what(), main: true, wrap: true, cell: whatCell },
				{ label: m.backup_gap_col_state(), hideBelow: 'sm', cell: stateCell }
			]}
		>
			{#snippet actions(g: BackupGap)}
				{#if !g.accepted && g.kind !== 'nameless' && g.kind !== 'unseen'}
					<LoadingButton
						variant="outline"
						class="tap"
						loading={verbs.busy(g.id)}
						aria-label={m.backup_gap_add_label({ name: nameOf(g) })}
						onclick={() => add(g)}
					>
						<!-- on a phone the text of the button left the name four short lines -->
						<PlusIcon class="sm:hidden" />
						<span class="max-sm:hidden">{m.backup_gap_add()}</span>
					</LoadingButton>
				{/if}
				<RowIconButton
					icon={g.accepted ? EyeIcon : EyeOffIcon}
					label={g.accepted
						? m.backup_gap_unaccept_label({ name: nameOf(g) })
						: (g.kind === 'unseen' ? m.backup_gap_mute_label : m.backup_gap_accept_label)({
								name: nameOf(g)
							})}
					title={g.accepted
						? m.backup_gap_unaccept()
						: g.kind === 'unseen'
							? m.backup_gap_mute()
							: m.backup_gap_accept()}
					disabled={verbs.busy(g.id)}
					onclick={() => accept(g)}
				/>
			{/snippet}
		</RecordTable>
	{/if}
</SectionCard>
