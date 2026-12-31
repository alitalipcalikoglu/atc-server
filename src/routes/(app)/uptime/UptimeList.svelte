<script lang="ts">
	import { addressQuery } from '#lib/address-query.js';
	import { RangeHistory } from '#lib/range-history.svelte.js';
	import { keptRanges, rangeLabels, rangeOptions } from '#lib/ranges.js';
	// The uptime monitors the user added (a site on its domain, an app on its port, or any public
	// address): state, uptime over a day, a week and a month, the last response time; a monitor is
	// added, changed, run now, paused or deleted here.
	import { toast } from '#lib/toast.js';
	import ActivityIcon from '@lucide/svelte/icons/activity';
	import ChartLineIcon from '@lucide/svelte/icons/chart-line';
	import PauseIcon from '@lucide/svelte/icons/pause';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import PlayIcon from '@lucide/svelte/icons/play';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import UptimeFields from './UptimeFields.svelte';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import HistoryCharts from '#lib/components/usage/HistoryCharts.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import RowTitle from '#lib/components/app/RowTitle.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SegmentedControl from '#lib/components/app/SegmentedControl.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import ViewDialog from '#lib/components/app/ViewDialog.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import { act } from '#lib/action-url.js';
	import { formatDateTime, formatDuration } from '#lib/format.js';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import {
		UPTIME_HISTORY_RANGES,
		uptimeTone,
		type UptimeKind,
		type UptimeHistoryRange,
		type UptimeTargets,
		type UptimeView
	} from '#lib/uptime.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		checks,
		targets,
		keepDays
	}: {
		checks: readonly UptimeView[];
		targets: UptimeTargets;
		/** Days of history the panel keeps (Settings › Maintenance). */
		keepDays: number;
	} = $props();

	/** So many of the sites nothing watches are named. */
	const NAMED = 5;
	let query = $state(addressQuery());
	let editing = $state<UptimeView | null>(null);
	let adding = $state(false);
	let deleting = $state<UptimeView | null>(null);
	const kindText: Record<UptimeKind, () => string> = {
		site: m.uptime_kind_site,
		app: m.uptime_kind_app,
		url: m.uptime_kind_url
	};
	let viewing = $state<UptimeView | null>(null);
	const history = new RangeHistory<UptimeHistoryRange>('24h');
	// while the history window is open, a tab that was away reads its range again
	$effect(() => (viewing ? history.watch() : undefined));
	const source = (c: UptimeView): string => `/api/uptime/${encodeURIComponent(c.id)}`;
	/** Time in the range shown that the monitor was on but measured nothing. */
	const unmeasured = $derived(history.shown?.unmeasuredMs ?? 0);
	/** Time in it the target was taken for down between two looks. */
	const assumed = $derived(history.shown?.assumedMs ?? 0);

	const stateText = (c: UptimeView): string =>
		!c.targetOn
			? m.uptime_state_unpublished()
			: !c.enabled
				? m.uptime_state_off()
				: c.state === 'up'
					? m.uptime_state_up()
					: c.state === 'down'
						? m.uptime_state_down()
						: m.uptime_state_unknown();
	const percent = (v: number | null): string =>
		v === null ? m.docker_value_none() : m.uptime_percent({ value: v });

	const verbs = new RowActions();
	const runNow = (c: UptimeView) =>
		verbs.run('run', { id: c.id }, (data) =>
			data.unmeasured
				? m.uptime_run_unmeasured({
						name: c.name,
						error: typeof data.error === 'string' ? data.error : ''
					})
				: data.up
					? m.uptime_run_up({ name: c.name, ms: Number(data.ms) })
					: m.uptime_run_down({
							name: c.name,
							error: typeof data.error === 'string' ? data.error : ''
						})
		);
	const toggle = (c: UptimeView) =>
		verbs.run('toggle', { id: c.id, on: String(!c.enabled) }, () =>
			c.enabled ? m.uptime_paused({ name: c.name }) : m.uptime_resumed({ name: c.name })
		);

	function show(c: UptimeView): void {
		viewing = c;
		void history.load(source(c), '24h', true);
	}
</script>

{#snippet nameCell(c: UptimeView)}
	<RowTitle name={c.name}>
		<StatusBadge
			tone="info"
			icon={false}
			text={c.target && c.target !== c.name
				? `${kindText[c.kind]()} · ${c.target}`
				: kindText[c.kind]()}
		/>
		<span
			data-testid="uptime-state"
			data-state={!c.targetOn ? 'unpublished' : c.enabled ? c.state : 'off'}
		>
			<StatusBadge tone={uptimeTone(c)} text={stateText(c)} />
		</span>
	</RowTitle>
	<div class="min-w-0 text-sm wrap-anywhere text-muted-foreground">
		<span class="font-mono">{c.url}</span>
		{#if c.enabled && (c.state === 'down' || c.unmeasuredNow) && c.lastError}
			<span>· {c.lastError}</span>
		{/if}
	</div>
	{#if c.enabled && c.unmeasuredMs >= 60_000}
		<Muted>{m.uptime_unmeasured_day({ duration: formatDuration(c.unmeasuredMs / 1000) })}</Muted>
	{/if}
{/snippet}

{#snippet dayCell(c: UptimeView)}{percent(c.percent['24h'])}{/snippet}
{#snippet weekCell(c: UptimeView)}{percent(c.percent['7d'])}{/snippet}
{#snippet monthCell(c: UptimeView)}{percent(c.percent['30d'])}{/snippet}
{#snippet msCell(c: UptimeView)}
	{c.lastMs !== null && c.enabled && c.state !== 'down'
		? m.uptime_ms({ ms: c.lastMs })
		: m.docker_value_none()}
{/snippet}

<SectionCard title={m.uptime_title()} description={m.uptime_desc()} layout="stack">
	{#snippet tools()}
		<SearchField
			count={checks.length}
			id="uptime-filter"
			label={m.uptime_filter()}
			bind:value={query}
		/>
		<RefreshButton scope="uptime" />
		<AddButton label={m.uptime_new()} onclick={() => (adding = true)} />
	{/snippet}
	<RecordTable
		label={m.uptime_title()}
		items={checks}
		{query}
		match={(c: UptimeView) => [c.name, c.url]}
		empty={{
			icon: ActivityIcon,
			title: m.uptime_empty_title(),
			description: m.uptime_empty_desc()
		}}
		rowKey={(c: UptimeView) => c.id}
		row={(c: UptimeView) => ({ 'data-testid': 'uptime-row', 'data-id': c.id })}
		columns={[
			{ label: m.uptime_col_target(), main: true, wrap: true, cell: nameCell },
			{ label: rangeLabels['24h'](), cell: dayCell },
			{ label: rangeLabels['7d'](), hideBelow: 'md', cell: weekCell },
			{ label: rangeLabels['30d'](), hideBelow: 'lg', cell: monthCell },
			{ label: m.uptime_col_response(), hideBelow: 'md', cell: msCell }
		]}
	>
		{#snippet actions(c: UptimeView)}
			<RowMenu look label={m.sites_row_menu({ name: c.name })}>
				<RowMenuItem
					look
					icon={ChartLineIcon}
					label={m.uptime_history()}
					onselect={() => show(c)}
				/>
				<RowMenuItem icon={PencilIcon} label={m.uptime_edit()} onselect={() => (editing = c)} />
				{#if c.enabled && c.targetOn}
					<RowMenuItem
						icon={RefreshCwIcon}
						label={m.uptime_run()}
						onselect={() => void runNow(c)}
					/>
				{/if}
				<RowMenuItem
					icon={c.enabled ? PauseIcon : PlayIcon}
					label={c.enabled ? m.uptime_pause() : m.uptime_resume()}
					onselect={() => void toggle(c)}
				/>
				<RowMenuItem
					icon={Trash2Icon}
					label={m.uptime_delete()}
					danger
					onselect={() => (deleting = c)}
				/>
			</RowMenu>
		{/snippet}
	</RecordTable>
	{#if targets.unwatched.length}
		<Muted data-testid="uptime-unwatched">
			{targets.unwatched.length > NAMED
				? m.uptime_unwatched_more({
						names: targets.unwatched.slice(0, NAMED).join(', '),
						count: targets.unwatched.length - NAMED
					})
				: m.uptime_unwatched({ names: targets.unwatched.join(', ') })}
		</Muted>
	{/if}
</SectionCard>

<FormDialog
	bind:open={adding}
	title={m.uptime_new_title()}
	description={m.uptime_new_desc()}
	action={act('create')}
	submitLabel={m.uptime_new_title()}
	onsuccess={(data: Record<string, unknown>) => {
		toast.success(m.uptime_created({ name: typeof data.name === 'string' ? data.name : '' }));
		adding = false;
	}}
>
	{#snippet children(errors: Record<string, string>)}
		<UptimeFields {targets} {errors} />
	{/snippet}
</FormDialog>

<FormDialog
	bind:open={() => editing !== null, (open) => !open && (editing = null)}
	title={m.uptime_edit_title({ name: editing?.name ?? '' })}
	description={editing?.kind === 'url' ? m.uptime_url_help_url() : m.uptime_edit_desc()}
	action={act('save')}
	fields={{ id: editing?.id ?? '' }}
	submitLabel={m.action_save()}
	onsuccess={() => {
		toast.success(m.uptime_saved({ name: editing?.name ?? '' }));
		editing = null;
	}}
>
	{#snippet children(errors: Record<string, string>)}
		{#if editing}
			<UptimeFields check={editing} {targets} {errors} />
		{/if}
	{/snippet}
</FormDialog>

<FormDialog
	bind:open={() => deleting !== null, (open) => !open && (deleting = null)}
	danger
	title={m.uptime_delete_title({ name: deleting?.name ?? '' })}
	description={m.uptime_delete_desc({ days: keepDays })}
	action={act('delete')}
	fields={{ id: deleting?.id ?? '' }}
	submitLabel={m.uptime_delete_submit()}
	onsuccess={() => {
		toast.success(m.uptime_deleted({ name: deleting?.name ?? '' }));
		deleting = null;
	}}
/>

<ViewDialog
	bind:open={() => viewing !== null, (open) => !open && (viewing = null)}
	title={m.uptime_history_title({ name: viewing?.name ?? '' })}
	description={viewing?.url}
	size="lg"
	testid="uptime-history"
>
	{#if viewing}
		<div class="flex min-w-0 flex-col gap-4">
			<SegmentedControl
				label={m.server_range_label()}
				value={history.range}
				options={rangeOptions(keptRanges(UPTIME_HISTORY_RANGES, keepDays))}
				onchange={(r: UptimeHistoryRange) => viewing && void history.load(source(viewing), r)}
			/>
			<div class="flex flex-wrap gap-x-6 gap-y-1 text-sm">
				<span>
					{m.uptime_summary({
						range: rangeLabels[history.shown?.range ?? history.range](),
						value: percent(history.shown?.percent ?? null)
					})}
				</span>
				<!-- keeps its place when there is none, so another range does not move the charts -->
				<span class={unmeasured < 60_000 ? 'invisible' : undefined}>
					<Muted as="span">
						{m.uptime_unmeasured({ duration: formatDuration(unmeasured / 1000) })}
					</Muted>
				</span>
				<span class={assumed < 60_000 ? 'invisible' : undefined}>
					<Muted as="span">
						{m.uptime_assumed({ duration: formatDuration(assumed / 1000) })}
					</Muted>
				</span>
				{#if viewing.historyFrom}
					<Muted as="span">
						{m.uptime_history_from({ time: formatDateTime(viewing.historyFrom) })}
					</Muted>
				{/if}
				{#if history.shown?.estimatedUntil}
					<Muted as="span">
						{m.uptime_estimated({ time: formatDateTime(history.shown.estimatedUntil) })}
					</Muted>
				{/if}
				{#if viewing.since}
					<Muted as="span">
						{m.uptime_since({ state: stateText(viewing), time: formatDateTime(viewing.since) })}
					</Muted>
				{/if}
			</div>
			<HistoryCharts
				shown={history.shown}
				loading={history.loading}
				failed={history.failed}
				empty={m.uptime_no_samples()}
				charts={[
					{
						key: 'ms',
						label: m.uptime_col_response(),
						format: 'ms',
						color: 'var(--chart-1)'
					},
					{
						key: 'up',
						label: m.uptime_chart_up(),
						format: 'percent',
						color: 'var(--chart-2)',
						max: 100
					}
				]}
			/>
		</div>
	{/if}
</ViewDialog>
