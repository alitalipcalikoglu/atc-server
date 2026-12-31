<script lang="ts">
	// What stops during a backup: the chosen ones only; the add window searches the rest.
	import { addressQuery } from '#lib/address-query.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import { formatDateTime, formatDuration } from '#lib/format.js';
	import { PAUSE_LIMIT_MINUTES } from '#lib/backups.js';
	import type { BackupData } from '#lib/server/backup/backup-view.js';
	import * as m from '#lib/paraglide/messages.js';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import XIcon from '@lucide/svelte/icons/x';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import LoadMore from '#lib/components/app/LoadMore.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RowIconButton from '#lib/components/app/RowIconButton.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import { matchesQuery } from '#lib/filter.js';
	import type { PauseChosen } from '#lib/backups.js';
	import PauseAddDialog from './PauseAddDialog.svelte';
	import { pauseKindLabel } from './pause-labels.js';
	/** Chosen rows shown at once; more with the list's end. */
	const PAUSE_LIST_STEP = 50;

	let { pause, downtime }: Pick<BackupData, 'pause' | 'downtime'> = $props();

	let adding = $state(false);
	let pauseQuery = $state(addressQuery());
	let pauseShown = $state(PAUSE_LIST_STEP);
	const verbs = new RowActions();
	const chosen = $derived(pause.chosen);
	const chosenMatch = $derived(
		chosen.filter((c) => matchesQuery(pauseQuery, c.name, pauseKindLabel(c.kind)))
	);
	const pauseSummary = $derived.by(() => {
		const n = (k: PauseChosen['kind']) => chosen.filter((c) => c.kind === k).length;
		return m.backup_pause_summary({
			apps: n('app'),
			stacks: n('stack'),
			containers: n('container'),
			choices: pause.choices
		});
	});
	const takeOff = (c: PauseChosen): void =>
		void verbs.run(
			'planPause',
			{ target: c.target, value: 'false' },
			() => m.backup_pause_off({ name: c.name }),
			{ key: c.target }
		);
</script>

{#snippet pauseName(c: PauseChosen)}
	<span class="flex min-w-0 flex-wrap items-center gap-2">
		<span class="min-w-0 break-words">{c.name}</span>
		{#if c.gone}<StatusBadge tone="warn" text={m.backup_pause_gone()} />{/if}
	</span>
{/snippet}

<PauseAddDialog bind:open={adding} />

<SectionCard
	title={m.backup_pause_title()}
	description={m.backup_pause_desc({ minutes: PAUSE_LIMIT_MINUTES })}
	layout="rows"
>
	{#snippet tools()}
		{#if chosen.length > 10}
			<SearchField
				id="pause-chosen-search"
				label={m.backup_pause_search()}
				count={chosen.length}
				bind:value={pauseQuery}
			/>
		{/if}
		<RefreshButton scope="backups" />
		{#if pause.choices > 0}
			<AddButton label={m.backup_pause_add()} onclick={() => (adding = true)} />
		{/if}
	{/snippet}
	{#if pause.live.length > 0}
		<div class="px-4 pt-3">
			<Notice tone="warn" title={m.backup_live_title()} testid="backup-live-copies">
				{m.backup_live_desc()}
				<ul class="mt-1 list-disc pl-5">
					{#each pause.live as l (`${l.kind}:${l.name}`)}
						<li class="wrap-anywhere">
							{m.backup_live_item({ name: l.name, services: l.services.join(', ') })}
						</li>
					{/each}
				</ul>
			</Notice>
		</div>
	{/if}
	{#if pause.choices === 0 && chosen.length === 0}
		<EmptyState title={m.backup_pause_none()} description={m.backup_pause_none_desc()} />
	{:else}
		<div class="px-4 py-3" data-testid="pause-summary"><Muted>{pauseSummary}</Muted></div>
		<RecordTable
			label={m.backup_pause_title()}
			testid="pause-chosen"
			items={chosenMatch.slice(0, pauseShown)}
			pageSize={Infinity}
			empty={{
				title: m.backup_pause_chosen_empty(),
				description: m.backup_pause_chosen_empty_desc()
			}}
			rowKey={(c: PauseChosen) => c.target}
			row={(c: PauseChosen) => ({ 'data-testid': 'pause-row', 'data-target': c.target })}
			columns={[
				{ label: m.backup_pause_col_name(), main: true, wrap: true, cell: pauseName },
				{
					label: m.backup_pause_col_kind(),
					hideBelow: 'sm',
					text: (c: PauseChosen) => pauseKindLabel(c.kind)
				}
			]}
		>
			{#snippet actions(c: PauseChosen)}
				<RowIconButton
					icon={XIcon}
					label={m.backup_pause_remove_label({ name: c.name })}
					title={m.backup_pause_remove()}
					disabled={verbs.busy(c.target)}
					onclick={() => takeOff(c)}
				/>
			{/snippet}
		</RecordTable>
		<LoadMore
			more={chosenMatch.length > pauseShown}
			load={() => {
				pauseShown += PAUSE_LIST_STEP;
				return Promise.resolve();
			}}
		/>
	{/if}
	{#if downtime}
		<div class="px-4 py-3" data-testid="backup-downtime">
			<Muted>
				{m.backup_pause_last({
					time: formatDateTime(downtime.at),
					duration: formatDuration(downtime.seconds)
				})}
			</Muted>
		</div>
	{/if}
</SectionCard>
