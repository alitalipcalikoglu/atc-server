<script lang="ts">
	import { track } from '#lib/loading.svelte.js';
	// Uptime of every site (through its domain) and app (on its port): state, uptime over a day, a
	// week and a month, the last response time; a check can be changed, run now or turned off.
	import { toast } from 'svelte-sonner';
	import ActivityIcon from '@lucide/svelte/icons/activity';
	import ChartLineIcon from '@lucide/svelte/icons/chart-line';
	import PauseIcon from '@lucide/svelte/icons/pause';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import PlayIcon from '@lucide/svelte/icons/play';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import MetricChart, { type MetricRow } from '#lib/components/app/MetricChart.svelte';
	import NumberField from '#lib/components/app/NumberField.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import RowTitle from '#lib/components/app/RowTitle.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SegmentedControl from '#lib/components/app/SegmentedControl.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import ViewDialog from '#lib/components/app/ViewDialog.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import { act } from '#lib/action-url.js';
	import { formatDateTime } from '#lib/format.js';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import {
		UPTIME_INTERVALS,
		UPTIME_RANGES,
		uptimeTone,
		type UptimeRange,
		type UptimeView
	} from '#lib/uptime.js';
	import * as m from '#lib/paraglide/messages.js';

	let { checks }: { checks: readonly UptimeView[] } = $props();

	let query = $state('');
	let editing = $state<UptimeView | null>(null);
	let viewing = $state<UptimeView | null>(null);
	let range = $state<UptimeRange>('24h');
	let points = $state<MetricRow[] | null>(null);

	const stateText = (c: UptimeView): string =>
		!c.enabled
			? m.uptime_state_off()
			: c.state === 'up'
				? m.uptime_state_up()
				: c.state === 'down'
					? m.uptime_state_down()
					: m.uptime_state_unknown();
	const percent = (v: number | null): string =>
		v === null ? m.docker_value_none() : m.uptime_percent({ value: v });
	const rangeLabels: Record<UptimeRange, () => string> = {
		'24h': m.uptime_range_24h,
		'7d': m.uptime_range_7d,
		'30d': m.uptime_range_30d
	};
	const intervalOptions = UPTIME_INTERVALS.map((v) => ({
		value: String(v),
		label: m.uptime_interval_option({ minutes: v })
	}));

	const verbs = new RowActions();
	const runNow = (c: UptimeView) =>
		verbs.run('monitorRun', { id: c.id }, (data) =>
			data.up
				? m.uptime_run_up({ name: c.name, ms: Number(data.ms) })
				: m.uptime_run_down({
						name: c.name,
						error: typeof data.error === 'string' ? data.error : ''
					})
		);
	const toggle = (c: UptimeView) =>
		verbs.run('monitorToggle', { id: c.id, on: String(!c.enabled) }, () =>
			c.enabled ? m.uptime_paused({ name: c.name }) : m.uptime_resumed({ name: c.name })
		);

	async function load(c: UptimeView, r: UptimeRange): Promise<void> {
		points = null;
		const res = await track(fetch(`/api/uptime/${encodeURIComponent(c.id)}?range=${r}`));
		if (!res.ok) {
			points = [];
			return;
		}
		const body = (await res.json()) as { points: { at: string; ms: number; up: number }[] };
		points = body.points;
	}
	function show(c: UptimeView): void {
		viewing = c;
		range = '24h';
		void load(c, range);
	}
</script>

{#snippet nameCell(c: UptimeView)}
	<RowTitle name={c.name}>
		<StatusBadge
			tone="info"
			icon={false}
			text={c.kind === 'site' ? m.uptime_kind_site() : m.uptime_kind_app()}
		/>
		<span data-testid="uptime-state" data-state={c.enabled ? c.state : 'off'}>
			<StatusBadge tone={uptimeTone(c)} text={stateText(c)} />
		</span>
	</RowTitle>
	<div class="min-w-0 text-sm wrap-anywhere text-muted-foreground">
		<span class="font-mono">{c.url}</span>
		{#if c.enabled && c.state === 'down' && c.lastError}
			<span>· {c.lastError}</span>
		{/if}
	</div>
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
		<RefreshButton scope="sites" />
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
			{ label: m.uptime_range_24h(), cell: dayCell },
			{ label: m.uptime_range_7d(), hideBelow: 'md', cell: weekCell },
			{ label: m.uptime_range_30d(), hideBelow: 'lg', cell: monthCell },
			{ label: m.uptime_col_response(), hideBelow: 'md', cell: msCell }
		]}
	>
		{#snippet actions(c: UptimeView)}
			<RowMenu label={m.sites_row_menu({ name: c.name })}>
				<RowMenuItem icon={ChartLineIcon} label={m.uptime_history()} onselect={() => show(c)} />
				<RowMenuItem icon={PencilIcon} label={m.uptime_edit()} onselect={() => (editing = c)} />
				{#if c.enabled}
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
			</RowMenu>
		{/snippet}
	</RecordTable>
</SectionCard>

<FormDialog
	bind:open={() => editing !== null, (open) => !open && (editing = null)}
	title={m.uptime_edit_title({ name: editing?.name ?? '' })}
	description={editing?.kind === 'app' ? m.uptime_edit_desc_app() : m.uptime_edit_desc_site()}
	action={act('monitorSave')}
	fields={{ id: editing?.id ?? '' }}
	submitLabel={m.action_save()}
	onsuccess={() => {
		toast.success(m.uptime_saved({ name: editing?.name ?? '' }));
		editing = null;
	}}
>
	{#snippet children(errors: Record<string, string>)}
		{#if editing}
			<TextField
				id="uptime-url"
				name="url"
				label={m.uptime_url()}
				value={editing.url}
				help={editing.kind === 'app' ? m.uptime_url_help_app() : m.uptime_url_help_site()}
				error={errors.url}
				required
			/>
			<SelectField
				id="uptime-interval"
				name="interval"
				label={m.uptime_interval()}
				options={intervalOptions}
				value={String(editing.interval)}
				error={errors.interval}
			/>
			<NumberField
				id="uptime-timeout"
				name="timeout"
				label={m.uptime_timeout()}
				suffix={m.uptime_seconds()}
				min={1}
				max={30}
				value={String(editing.timeoutSec)}
				error={errors.timeout}
			/>
			<NumberField
				id="uptime-status"
				name="expectStatus"
				label={m.uptime_expect_status()}
				help={m.uptime_expect_status_help()}
				min={100}
				max={599}
				value={editing.expectStatus === null ? '' : String(editing.expectStatus)}
				error={errors.expectStatus}
			/>
			<TextField
				id="uptime-keyword"
				name="keyword"
				label={m.uptime_keyword()}
				help={m.uptime_keyword_help()}
				value={editing.keyword ?? ''}
				error={errors.keyword}
			/>
		{/if}
	{/snippet}
</FormDialog>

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
				label={m.uptime_range()}
				value={range}
				options={UPTIME_RANGES.map((r) => ({ value: r, label: rangeLabels[r]() }))}
				onchange={(r: UptimeRange) => {
					range = r;
					if (viewing) void load(viewing, r);
				}}
			/>
			<div class="flex flex-wrap gap-x-6 gap-y-1 text-sm">
				<span>
					{m.uptime_summary({
						range: rangeLabels[range](),
						value: percent(viewing.percent[range])
					})}
				</span>
				{#if viewing.since}
					<Muted as="span">
						{m.uptime_since({ state: stateText(viewing), time: formatDateTime(viewing.since) })}
					</Muted>
				{/if}
			</div>
			{#if points === null}
				<Muted>{m.uptime_loading()}</Muted>
			{:else if points.length === 0}
				<Muted>{m.uptime_no_samples()}</Muted>
			{:else}
				<MetricChart
					title={m.uptime_col_response()}
					data={points}
					series={[{ key: 'ms', label: m.uptime_col_response(), color: 'var(--chart-1)' }]}
					format="ms"
					{range}
				/>
				<MetricChart
					title={m.uptime_chart_up()}
					data={points}
					series={[{ key: 'up', label: m.uptime_chart_up(), color: 'var(--chart-2)' }]}
					format="percent"
					max={100}
					{range}
				/>
			{/if}
		</div>
	{/if}
</ViewDialog>
