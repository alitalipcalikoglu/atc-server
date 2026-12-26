<script lang="ts">
	import UnreadNotice from '#lib/components/app/UnreadNotice.svelte';
	import TasksTab from './TasksTab.svelte';
	import ServicesTab from './ServicesTab.svelte';
	import ServerJournalTab from './ServerJournalTab.svelte';
	import { viewLabels } from './service-views.js';
	import VpnTab from './VpnTab.svelte';
	import { keptRanges, rangeOptions } from '#lib/ranges.js';
	import { untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { Latest } from '#lib/latest.js';
	import { HIDDEN_GRACE_MS } from '#lib/sse-client.svelte.js';
	import { whenVisible } from '#lib/visible.js';
	import { page } from '$app/state';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import AgentDownAlert from '#lib/components/app/AgentDownAlert.svelte';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import SelfCard from './SelfCard.svelte';
	import MetricChart from '#lib/components/app/MetricChart.svelte';
	import DocsLink from '#lib/components/app/DocsLink.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import SegmentedControl from '#lib/components/app/SegmentedControl.svelte';
	import DiskUsage from '#lib/components/app/DiskUsage.svelte';
	import RemoteDisksCard from './RemoteDisksCard.svelte';
	import QuotaCard from '#lib/components/disk/QuotaCard.svelte';
	import SettingsTab from './SettingsTab.svelte';
	import StatTile from '#lib/components/app/StatTile.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { formatBytes, formatDateTime, formatDuration, formatPercent } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import { createStatsStream } from '#lib/stats-stream.svelte.js';
	import { memoryScale } from '#lib/shared/stats.js';
	import {
		appendLive,
		RANGE_MS,
		RANGE_VALUES,
		statsToPoint,
		type MetricPoint,
		type RangeValue,
		type Stats
	} from '#lib/shared/stats.js';
	import type { PageProps } from './$types';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import PageTabs from '#lib/components/app/PageTabs.svelte';
	import Notice from '#lib/components/app/Notice.svelte';

	type Disk = NonNullable<PageProps['data']['disks']>[number];

	let { data }: PageProps = $props();

	const tabLabels = {
		overview: m.server_tab_overview,
		disks: m.server_tab_disks,
		tasks: m.server_tab_tasks,
		vpn: m.server_tab_vpn,
		services: m.nav_services,
		journal: m.services_tab_journal,
		settings: m.server_tab_settings
	};
	const ranges = $derived(keptRanges(RANGE_VALUES, data.metricsDays));

	const range = $derived.by((): RangeValue => {
		const r = page.url.searchParams.get('range');
		return ranges.find((x) => x === r) ?? '1h';
	});

	function navigate(key: 'tab' | 'range', value: string): void {
		const params = new SvelteURLSearchParams(page.url.search);
		params.set(key, value);
		void goto(`?${params.toString()}`, { reset: false });
	}

	// ---- live tiles and charts -------------------------------------------------------------------
	const stream = createStatsStream();
	let live = $state<Stats | null>(null);
	let points = $state<MetricPoint[]>([]);
	let historyFailed = $state(false);
	const stats = $derived(live ?? data.stats);

	function onStats(s: Stats): void {
		live = s;
		if (range === '1h') points = appendLive(points, statsToPoint(s), RANGE_MS['1h']);
	}

	$effect(() => {
		if (!data.agentUp || data.tab !== 'overview') return;
		return stream.start(onStats);
	});

	// The charts of the chosen range. Read again by the cards' refresh buttons and once when a tab
	// that was away is looked at again: nothing was added to them meanwhile.
	const historyAsked = new Latest();
	async function loadHistory(wanted: RangeValue = range): Promise<void> {
		historyFailed = false;
		try {
			const got = await historyAsked.run(async (signal) => {
				const res = await fetch(`/api/stats/history?range=${wanted}`, { signal });
				if (!res.ok) throw new Error(String(res.status));
				return (await res.json()) as { points: MetricPoint[] };
			});
			if (got) points = got.value.points;
		} catch {
			historyFailed = true;
		}
	}
	$effect(() => {
		if (!data.agentUp || data.tab !== 'overview') return;
		const wanted = range;
		untrack(() => void loadHistory(wanted));
		const stopVisible = whenVisible(
			() => undefined,
			() => void loadHistory(wanted),
			HIDDEN_GRACE_MS
		);
		return () => {
			stopVisible();
			historyAsked.cancel();
		};
	});

	// the memory chart reaches to the server's RAM, not to the highest use in the range: after a RAM
	// upgrade the old peak (near the old size) must not look like a full machine
	const memMax = $derived(
		memoryScale(stats?.memory.totalBytes ?? points.at(-1)?.memTotal ?? 0, points)
	);
	const chartRows = $derived(
		points.map((p) => ({
			...p,
			cpu: p.cpuPct,
			mem: p.memUsed,
			swap: p.swapUsed,
			rx: p.netRx,
			tx: p.netTx,
			read: p.diskRead,
			write: p.diskWrite
		}))
	);
	const memPercent = $derived(
		stats && stats.memory.totalBytes > 0
			? (stats.memory.usedBytes / stats.memory.totalBytes) * 100
			: 0
	);
	const dash = '—';

	const infoItems = $derived(
		data.info
			? [
					{ label: m.server_info_hostname(), value: data.info.hostname },
					{
						label: m.server_info_os(),
						value: `${data.info.os.name} ${data.info.os.version}`.trim()
					},
					{ label: m.server_info_kernel(), value: data.info.kernel },
					{ label: m.server_info_arch(), value: data.info.arch },
					{
						label: m.server_info_cpu(),
						value: m.server_info_cpu_value({
							model: data.info.cpu.model,
							cores: data.info.cpu.cores
						})
					},
					{ label: m.server_info_boot(), value: formatDateTime(data.info.bootTime) }
				]
			: []
	);
</script>

{#snippet mountCell(disk: Disk)}
	<div class="font-mono break-all">{disk.mount}</div>
	<div class="text-xs text-muted-foreground sm:hidden">
		{disk.device} · {disk.fstype}
	</div>
{/snippet}

{#snippet usedCell(disk: Disk)}
	<DiskUsage used={disk.usedBytes} total={disk.totalBytes} mount={disk.mount} />
{/snippet}

<PageTitle
	section={`${data.services && data.services.view !== 'services' ? `${viewLabels[data.services.view]()} · ` : ''}${tabLabels[data.tab]()} · ${m.nav_server()}`}
/>

<PageHeader title={m.nav_server()}>
	{#snippet meta()}{m.server_desc()}{/snippet}
	{#snippet badges()}
		{#if data.agentUp && data.tab === 'overview'}
			<StatusBadge
				tone={stream.connected ? 'ok' : 'warn'}
				text={stream.connected ? m.server_live() : m.server_live_reconnecting()}
			/>
		{/if}
	{/snippet}
	{#snippet actions()}
		{#if data.tab === 'vpn'}<DocsLink doc="vpn" />
		{:else if data.tab === 'tasks'}<DocsLink doc="monitoring" />
		{:else}<DocsLink doc="server" />{/if}
	{/snippet}
</PageHeader>

<UnreadNotice reason={data.unread} scope="server" />

<PageTabs
	tabs={['overview', 'disks', 'tasks', 'vpn', 'services', 'journal', 'settings'] as const}
	labels={tabLabels}
	value={data.tab}
	onselect={(v: string) => navigate('tab', v)}
>
	{#snippet children(t: keyof typeof tabLabels)}
		{#if t === 'overview'}
			{#if !data.agentUp}
				<AgentDownAlert path={data.socketPath} />
			{:else}
				<CardGrid cols={3}>
					<StatTile
						label={m.server_stat_cpu()}
						value={stats ? formatPercent(stats.cpu.usagePct) : dash}
						hint={stats ? m.server_stat_cpu_hint({ cores: stats.cpu.cores.length }) : undefined}
					/>
					<StatTile
						label={m.server_stat_memory()}
						value={stats
							? m.server_stat_memory_value({
									used: formatBytes(stats.memory.usedBytes),
									total: formatBytes(stats.memory.totalBytes)
								})
							: dash}
						hint={stats
							? m.server_stat_memory_hint({ percent: formatPercent(memPercent) })
							: undefined}
					/>
					<StatTile
						label={m.server_stat_swap()}
						value={stats ? formatBytes(stats.memory.swapUsedBytes) : dash}
						hint={stats
							? m.server_stat_swap_hint({ total: formatBytes(stats.memory.swapTotalBytes) })
							: undefined}
					/>
					<StatTile
						label={m.server_stat_load()}
						value={stats ? stats.loadavg.map((l) => l.toFixed(2)).join(' ') : dash}
						hint={m.server_stat_load_hint()}
					/>
					<StatTile
						label={m.stat_uptime()}
						value={stats ? formatDuration(stats.uptimeSec) : dash}
					/>
					<StatTile
						label={m.server_stat_processes()}
						value={stats ? String(stats.processes) : dash}
					/>
				</CardGrid>

				<div class="flex min-w-0 flex-wrap items-center justify-between gap-3">
					<SegmentedControl
						value={range}
						options={rangeOptions(ranges)}
						label={m.server_range_label()}
						onchange={(v: RangeValue) => navigate('range', v)}
					/>
					{#if historyFailed}
						<Notice tone="err" title={m.server_history_failed()} />
					{/if}
				</div>

				{#snippet chartTools()}
					<RefreshButton onrefresh={() => loadHistory()} />
				{/snippet}
				<CardGrid>
					<SectionCard title={m.chart_cpu()} class="min-w-0" tools={chartTools}>
						<MetricChart
							title={m.chart_cpu()}
							data={chartRows}
							{range}
							format="percent"
							max={100}
							series={[{ key: 'cpu', label: m.chart_series_cpu(), color: 'var(--chart-1)' }]}
						/>
					</SectionCard>
					<SectionCard title={m.chart_memory()} class="min-w-0" tools={chartTools}>
						<MetricChart
							title={m.chart_memory()}
							data={chartRows}
							{range}
							format="bytes"
							max={memMax}
							series={[
								{ key: 'mem', label: m.chart_series_mem(), color: 'var(--chart-2)' },
								{ key: 'swap', label: m.chart_series_swap(), color: 'var(--chart-3)' }
							]}
						/>
					</SectionCard>
					<SectionCard title={m.chart_network()} class="min-w-0" tools={chartTools}>
						<MetricChart
							title={m.chart_network()}
							data={chartRows}
							{range}
							format="rate"
							series={[
								{ key: 'rx', label: m.chart_series_rx(), color: 'var(--chart-1)' },
								{ key: 'tx', label: m.chart_series_tx(), color: 'var(--chart-4)' }
							]}
						/>
					</SectionCard>
					<SectionCard title={m.chart_disk_io()} class="min-w-0" tools={chartTools}>
						<MetricChart
							title={m.chart_disk_io()}
							data={chartRows}
							{range}
							format="rate"
							series={[
								{ key: 'read', label: m.chart_series_read(), color: 'var(--chart-2)' },
								{ key: 'write', label: m.chart_series_write(), color: 'var(--chart-5)' }
							]}
						/>
					</SectionCard>
				</CardGrid>

				{#if data.info}
					<SectionCard title={m.server_system_title()} description={m.server_system_description()}>
						<KeyValue items={infoItems} />
					</SectionCard>
				{/if}
			{/if}
			{#if data.self}
				<SelfCard self={data.self} />
			{/if}
		{:else if t === 'disks'}
			{#if !data.agentUp}
				<AgentDownAlert path={data.socketPath} />
			{/if}
			<SectionCard title={m.disk_title()} description={m.disk_description()}>
				{#snippet tools()}
					<RefreshButton scope="server" />
				{/snippet}

				<RecordTable
					label={m.disk_title()}
					items={data.disks ?? []}
					empty={{ title: m.disk_empty_title(), description: m.disk_empty_description() }}
					rowKey={(disk: Disk) => disk.mount}
					row={() => ({ 'data-testid': 'disk-row' })}
					columns={[
						{ label: m.disk_col_mount(), cell: mountCell },
						{
							label: m.disk_col_device(),
							hideBelow: 'sm',
							mono: true,
							text: (disk: Disk) => disk.device
						},
						{ label: m.disk_col_type(), hideBelow: 'sm', text: (disk: Disk) => disk.fstype },
						{ label: m.disk_col_used(), cell: usedCell },
						{
							label: m.disk_col_available(),
							hideBelow: 'md',
							right: true,
							text: (disk: Disk) => formatBytes(disk.availableBytes)
						},
						{
							label: m.disk_col_inodes(),
							hideBelow: 'md',
							right: true,
							text: (disk: Disk) =>
								disk.inodesTotal && disk.inodesFree !== undefined
									? m.disk_inodes_used({
											percent: Math.round(
												((disk.inodesTotal - disk.inodesFree) / disk.inodesTotal) * 100
											)
										})
									: m.disk_inodes_none()
						}
					]}
				/>
			</SectionCard>
			{#if data.agentUp && data.tab === 'disks'}
				<RemoteDisksCard disks={data.remoteDisks} />
			{/if}
			{#if data.quota}
				<QuotaCard quota={data.quota} />
			{/if}
		{:else if t === 'tasks'}
			{#if data.tasks}
				<TasksTab {...data.tasks} />
			{/if}
		{:else if t === 'vpn'}
			{#if data.vpn}
				<VpnTab vpn={data.vpn} />
			{/if}
		{:else if t === 'services'}
			{#if data.services}
				<ServicesTab data={data.services} />
			{/if}
		{:else if t === 'journal'}
			{#if data.journal}
				<ServerJournalTab data={data.journal} />
			{/if}
		{:else if t === 'settings'}
			{#if !data.agentUp || !data.settings}
				<AgentDownAlert path={data.socketPath} />
			{:else}
				<SettingsTab settings={data.settings} updatesView={data.updatesView} />
			{/if}
		{/if}
	{/snippet}
</PageTabs>
