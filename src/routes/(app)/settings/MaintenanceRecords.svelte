<script lang="ts">
	// What the panel keeps of each kind of record, and a way to prune it now.
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import { RECORD_LIMITS } from '#lib/maintenance.js';
	import { formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { RecordStatus } from '#lib/server/panel/records.js';
	import EraserIcon from '@lucide/svelte/icons/eraser';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import { recordLabels } from './record-labels.js';

	let { status }: { status: RecordStatus[] } = $props();

	const limitText = (s: RecordStatus) =>
		RECORD_LIMITS[s.kind].unit === 'days'
			? m.maintenance_limit_days({ days: s.limit })
			: m.maintenance_limit_count({ count: s.limit });
	const totalStale = $derived(status.reduce((a, s) => a + s.stale, 0));

	const pruned = (data: Record<string, unknown>): string =>
		m.maintenance_pruned({ count: Number(data.deleted ?? 0) });
</script>

{#snippet recordKind(s: RecordStatus)}
	{recordLabels[s.kind]()}
	<div class="text-xs text-muted-foreground">{limitText(s)}</div>
{/snippet}

<SectionCard
	title={m.maintenance_records_title()}
	description={m.maintenance_records_desc()}
	data-testid="maintenance-records"
>
	{#snippet tools()}
		<RefreshButton scope="settings" />
		{#if totalStale > 0}
			<ConfirmForm
				action="?tab=maintenance&/pruneAllRecords"
				iconComponent={EraserIcon}
				label={m.maintenance_prune_all()}
				title={m.maintenance_prune_all_title()}
				description={m.maintenance_prune_all_desc({ count: totalStale })}
				confirmLabel={m.maintenance_prune_confirm()}
				done={pruned}
			/>
		{/if}
	{/snippet}

	<RecordTable
		label={m.maintenance_records_title()}
		items={status}
		rowKey={(s: RecordStatus) => s.kind}
		row={(s: RecordStatus) => ({
			'data-testid': 'record-row',
			'data-kind': s.kind,
			'data-stale': s.stale
		})}
		columns={[
			{ label: m.maintenance_col_kind(), main: true, wrap: true, cell: recordKind },
			{
				label: m.maintenance_col_count(),
				hideBelow: 'sm',
				right: true,
				text: (s: RecordStatus) => s.count
			},
			{
				label: m.maintenance_col_oldest(),
				hideBelow: 'md',
				text: (s: RecordStatus) => (s.oldest ? formatDateTime(s.oldest) : '—')
			},
			{ label: m.maintenance_col_stale(), right: true, text: (s: RecordStatus) => s.stale }
		]}
	>
		{#snippet actions(s: RecordStatus)}
			{#if s.stale > 0}
				<ConfirmForm
					action="?tab=maintenance&/pruneRecords"
					fields={{ kind: s.kind }}
					label={m.maintenance_prune()}
					title={m.maintenance_prune_title({ kind: recordLabels[s.kind]() })}
					description={m.maintenance_prune_desc({ count: s.stale, limit: limitText(s) })}
					confirmLabel={m.maintenance_prune_confirm()}
					done={pruned}
				/>
			{:else}
				<Muted as="span">{m.maintenance_clean()}</Muted>
			{/if}
		{/snippet}
	</RecordTable>
</SectionCard>
