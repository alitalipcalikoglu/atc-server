<script lang="ts">
	// The drawing part of MetricChart, in its own chunk: layerchart loads with the first chart shown.
	import { AreaChart } from 'layerchart';
	import { ChartTooltip } from '#lib/components/ui/chart/index.js';
	import type { MetricSeries } from './MetricChart.svelte';

	let {
		rows,
		series,
		fmt,
		max,
		axisFormat
	}: {
		rows: { at: Date; [key: string]: number | string | Date }[];
		series: readonly MetricSeries[];
		fmt: (v: number) => string;
		max?: number;
		axisFormat: (d: Date) => string;
	} = $props();

	const tooltipLabel = (d: unknown) =>
		d instanceof Date ? `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC` : String(d);
</script>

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
		<ChartTooltip labelFormatter={tooltipLabel}>
			{#snippet formatter({ value, name, item })}
				<span
					class="size-2.5 shrink-0 rounded-[2px]"
					style:background-color={(item as { color?: string }).color}
					aria-hidden="true"
				></span>
				<span class="flex-1 text-muted-foreground">{name}</span>
				<span class="font-medium text-foreground tabular-nums">{fmt(Number(value))}</span>
			{/snippet}
		</ChartTooltip>
	{/snippet}
</AreaChart>
