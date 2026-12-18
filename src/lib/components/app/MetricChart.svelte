<script lang="ts">
	import { onMount } from 'svelte';
	import { AreaChart } from 'layerchart';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import * as Chart from '#lib/components/ui/chart/index.js';
	import { formatBytes, formatPercent, formatRate } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';

	export type MetricFormat = 'percent' | 'bytes' | 'rate' | 'number' | 'ms';
	export type MetricSeries = { key: string; label: string; color: string };
	export type MetricRow = { at: string; [key: string]: number | string };

	let {
		title,
		data,
		series,
		format = 'number',
		max,
		range = '1h'
	}: {
		title: string;
		data: readonly MetricRow[];
		series: readonly MetricSeries[];
		format?: MetricFormat;
		/** Fixed upper bound of the y axis (e.g. 100 for percentages). */
		max?: number;
		range?: string;
	} = $props();

	// LayerChart renders inline style attributes during SSR, which the CSP forbids; drawing the chart
	// after mount sets them through the CSSOM instead.
	let mounted = $state(false);
	onMount(() => {
		mounted = true;
	});

	const formatters: Record<MetricFormat, (v: number) => string> = {
		percent: formatPercent,
		bytes: formatBytes,
		rate: formatRate,
		number: (v) => String(Math.round(v * 100) / 100),
		ms: (v) => m.uptime_ms({ ms: Math.round(v) })
	};
	const fmt = $derived(formatters[format]);

	// Labels only: colours go straight to the series as CSS variables, so the container never emits
	// its theme <style> element (the CSP forbids inline styles).
	const config = $derived(Object.fromEntries(series.map((s) => [s.key, { label: s.label }])));
	const rows = $derived(data.map((d) => ({ ...d, at: new Date(d.at) })));
	// Fixed 2-digit clock for a day or less; date + hour for longer ranges (UTC like the rest of the UI).
	const axisFormat = $derived((d: Date) => {
		const p = (n: number) => String(n).padStart(2, '0');
		const time = `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
		return range === '1h' || range === '24h'
			? time
			: `${p(d.getUTCDate())}.${p(d.getUTCMonth() + 1)} ${time}`;
	});
	const tooltipLabel = (d: unknown) =>
		d instanceof Date ? `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC` : String(d);
</script>

<Chart.Container
	{config}
	class="aspect-auto h-56 w-full min-w-0"
	role="img"
	aria-label={m.chart_aria({ title })}
	data-testid="metric-chart"
	data-points={rows.length}
>
	{#if !mounted}
		<Skeleton class="size-full" />
	{:else if rows.length === 0}
		<div class="flex size-full items-center justify-center text-sm text-muted-foreground">
			{m.chart_empty()}
		</div>
	{:else}
		<AreaChart
			data={rows}
			x="at"
			series={series.map((s) => ({ key: s.key, label: s.label, color: s.color }))}
			seriesLayout="overlap"
			yDomain={max === undefined ? undefined : [0, max]}
			padding={{ left: 56, bottom: 24, right: 8, top: 8 }}
			props={{
				area: { fillOpacity: 0.15, line: { class: 'stroke-2' } },
				xAxis: { format: axisFormat, ticks: 4 },
				yAxis: { format: (v: number) => fmt(v), ticks: 4 }
			}}
		>
			{#snippet tooltip()}
				<Chart.Tooltip labelFormatter={tooltipLabel}>
					{#snippet formatter({ value, name, item })}
						<span
							class="size-2.5 shrink-0 rounded-[2px]"
							style:background-color={(item as { color?: string }).color}
							aria-hidden="true"
						></span>
						<span class="flex-1 text-muted-foreground">{name}</span>
						<span class="font-medium text-foreground tabular-nums">{fmt(Number(value))}</span>
					{/snippet}
				</Chart.Tooltip>
			{/snippet}
		</AreaChart>
	{/if}
</Chart.Container>
