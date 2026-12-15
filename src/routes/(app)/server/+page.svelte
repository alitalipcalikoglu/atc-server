<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import * as Alert from '#lib/components/ui/alert/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Progress from '#lib/components/ui/progress/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import TabList from '#lib/components/app/TabList.svelte';
	import AgentDownAlert from '#lib/components/app/AgentDownAlert.svelte';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import MetricChart from '#lib/components/app/MetricChart.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import SegmentedControl from '#lib/components/app/SegmentedControl.svelte';
	import SettingsTab from './SettingsTab.svelte';
	import StatTile from '#lib/components/app/StatTile.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { formatBytes, formatDateTime, formatDuration, formatPercent } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import { createStatsStream } from '#lib/stats-stream.svelte.js';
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

	let { data }: PageProps = $props();

	const tabLabels = {
		overview: m.server_tab_overview,
		disks: m.server_tab_disks,
		settings: m.server_tab_settings
	};
	const rangeLabels: Record<RangeValue, () => string> = {
		'1h': m.server_range_1h,
		'24h': m.server_range_24h,
		'7d': m.server_range_7d,
		'30d': m.server_range_30d
	};
	const rangeOptions = RANGE_VALUES.map((value) => ({ value, label: rangeLabels[value]() }));

	const range = $derived.by((): RangeValue => {
		const r = page.url.searchParams.get('range');
		return RANGE_VALUES.find((x) => x === r) ?? '1h';
	});

	function navigate(key: 'tab' | 'range', value: string): void {
		const params = new SvelteURLSearchParams(page.url.search);
		params.set(key, value);
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- same-page query change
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

	$effect(() => {
		if (!data.agentUp || data.tab !== 'overview') return;
		const wanted = range;
		const ctrl = new AbortController();
		historyFailed = false;
		fetch(`/api/stats/history?range=${wanted}`, { signal: ctrl.signal })
			.then(async (res) => {
				if (!res.ok) throw new Error(String(res.status));
				const body = (await res.json()) as { points: MetricPoint[] };
				points = body.points;
			})
			.catch((err: Error) => {
				if (err.name !== 'AbortError') historyFailed = true;
			});
		return () => ctrl.abort();
	});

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

	const diskPercent = (used: number, total: number) => (total > 0 ? (used / total) * 100 : 0);
</script>

<PageTitle section={m.nav_server()} />

<PageHeader title={m.nav_server()}>
	{#snippet badges()}
		{#if data.agentUp && data.tab === 'overview'}
			<StatusBadge
				tone={stream.connected ? 'ok' : 'warn'}
				text={stream.connected ? m.server_live() : m.server_live_reconnecting()}
			/>
		{/if}
	{/snippet}
</PageHeader>

<Tabs.Root value={data.tab} onValueChange={(v: string) => navigate('tab', v)}>
	<TabList>
		{#each ['overview', 'disks', 'settings'] as const as t (t)}
			<Tabs.Trigger value={t} class="tap">{tabLabels[t]()}</Tabs.Trigger>
		{/each}
	</TabList>

	<Tabs.Content value="overview" class="flex flex-col gap-section">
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
				<StatTile label={m.stat_uptime()} value={stats ? formatDuration(stats.uptimeSec) : dash} />
				<StatTile
					label={m.server_stat_processes()}
					value={stats ? String(stats.processes) : dash}
				/>
			</CardGrid>

			<div class="flex min-w-0 flex-wrap items-center justify-between gap-3">
				<SegmentedControl
					value={range}
					options={rangeOptions}
					label={m.server_range_label()}
					onchange={(v: RangeValue) => navigate('range', v)}
				/>
				{#if historyFailed}
					<Alert.Root variant="destructive" role="alert" class="w-auto">
						<Alert.Title>{m.server_history_failed()}</Alert.Title>
					</Alert.Root>
				{/if}
			</div>

			<CardGrid>
				<Card.Root class="min-w-0">
					<Card.Header>
						<Card.Title><h2>{m.chart_cpu()}</h2></Card.Title>
					</Card.Header>
					<Card.Content>
						<MetricChart
							title={m.chart_cpu()}
							data={chartRows}
							{range}
							format="percent"
							max={100}
							series={[{ key: 'cpu', label: m.chart_series_cpu(), color: 'var(--chart-1)' }]}
						/>
					</Card.Content>
				</Card.Root>
				<Card.Root class="min-w-0">
					<Card.Header>
						<Card.Title><h2>{m.chart_memory()}</h2></Card.Title>
					</Card.Header>
					<Card.Content>
						<MetricChart
							title={m.chart_memory()}
							data={chartRows}
							{range}
							format="bytes"
							series={[
								{ key: 'mem', label: m.chart_series_mem(), color: 'var(--chart-2)' },
								{ key: 'swap', label: m.chart_series_swap(), color: 'var(--chart-3)' }
							]}
						/>
					</Card.Content>
				</Card.Root>
				<Card.Root class="min-w-0">
					<Card.Header>
						<Card.Title><h2>{m.chart_network()}</h2></Card.Title>
					</Card.Header>
					<Card.Content>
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
					</Card.Content>
				</Card.Root>
				<Card.Root class="min-w-0">
					<Card.Header>
						<Card.Title><h2>{m.chart_disk_io()}</h2></Card.Title>
					</Card.Header>
					<Card.Content>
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
					</Card.Content>
				</Card.Root>
			</CardGrid>

			{#if data.info}
				<Card.Root>
					<Card.Header>
						<Card.Title><h2>{m.server_system_title()}</h2></Card.Title>
						<Card.Description>{m.server_system_description()}</Card.Description>
					</Card.Header>
					<Card.Content>
						<KeyValue items={infoItems} />
					</Card.Content>
				</Card.Root>
			{/if}
		{/if}
	</Tabs.Content>

	<Tabs.Content value="disks" class="flex flex-col gap-section">
		{#if !data.agentUp}
			<AgentDownAlert path={data.socketPath} />
		{/if}
		<Card.Root>
			<Card.Header>
				<Card.Title><h2>{m.disk_title()}</h2></Card.Title>
				<Card.Description>{m.disk_description()}</Card.Description>
				<Card.Action><RefreshButton scope="server" /></Card.Action>
			</Card.Header>
			<Card.Content>
				{#if data.disks && data.disks.length > 0}
					<Table.Root aria-label={m.disk_title()}>
						<Table.Header>
							<Table.Row>
								<Table.Head>{m.disk_col_mount()}</Table.Head>
								<Table.Head class="hidden sm:table-cell">{m.disk_col_device()}</Table.Head>
								<Table.Head class="hidden sm:table-cell">{m.disk_col_type()}</Table.Head>
								<Table.Head>{m.disk_col_used()}</Table.Head>
								<Table.Head class="hidden text-right md:table-cell">
									{m.disk_col_available()}
								</Table.Head>
							</Table.Row>
						</Table.Header>
						<Table.Body>
							{#each data.disks as disk (disk.mount)}
								{@const pct = diskPercent(disk.usedBytes, disk.totalBytes)}
								<Table.Row data-testid="disk-row">
									<Table.Cell class="align-top">
										<div class="font-mono break-all">{disk.mount}</div>
										<div class="text-xs text-muted-foreground sm:hidden">
											{disk.device} · {disk.fstype}
										</div>
									</Table.Cell>
									<Table.Cell class="hidden align-top font-mono sm:table-cell">
										{disk.device}
									</Table.Cell>
									<Table.Cell class="hidden align-top sm:table-cell">{disk.fstype}</Table.Cell>
									<Table.Cell class="min-w-40 align-top">
										<div class="flex flex-col gap-1.5">
											<div class="flex flex-wrap justify-between gap-x-2 text-sm tabular-nums">
												<span>
													{m.disk_usage({
														used: formatBytes(disk.usedBytes),
														total: formatBytes(disk.totalBytes)
													})}
												</span>
												<span
													class={pct >= 90 ? 'text-destructive' : pct >= 80 ? 'text-warning' : ''}
												>
													{formatPercent(pct)}
												</span>
											</div>
											<Progress.Root
												value={pct}
												aria-label={m.disk_usage_aria({ mount: disk.mount })}
											/>
										</div>
									</Table.Cell>
									<Table.Cell class="hidden text-right align-top tabular-nums md:table-cell">
										{formatBytes(disk.availableBytes)}
									</Table.Cell>
								</Table.Row>
							{/each}
						</Table.Body>
					</Table.Root>
				{:else}
					<EmptyState title={m.disk_empty_title()} description={m.disk_empty_description()} />
				{/if}
			</Card.Content>
		</Card.Root>
	</Tabs.Content>

	<Tabs.Content value="settings" class="flex flex-col gap-section">
		<!-- the tab switches before its data arrives: nothing is shown until the load lands -->
		{#if data.tab === 'settings'}
			{#if !data.agentUp || !data.settings}
				<AgentDownAlert path={data.socketPath} />
			{:else}
				<SettingsTab settings={data.settings} />
			{/if}
		{/if}
	</Tabs.Content>
</Tabs.Root>
