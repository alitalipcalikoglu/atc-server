<script module lang="ts">
	export type MetricFormat = 'percent' | 'bytes' | 'rate' | 'number' | 'ms';
	export type MetricSeries = { key: string; label: string; color: string };
	export type MetricRow = { at: string; [key: string]: number | string };

	type Dated = { at: Date; [key: string]: number | string | Date };
	const known = new WeakMap<MetricRow, Dated>();
	/**
	 * A sample as the chart reads it, made once: a live sample came every five seconds, and each of
	 * the page's charts copied all seven hundred of the hour for it.
	 */
	function dated(row: MetricRow): Dated {
		let made = known.get(row);
		if (!made) known.set(row, (made = { ...row, at: new Date(row.at) }));
		return made;
	}
</script>

<script lang="ts">
	import { onMount } from 'svelte';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import ChartContainer from '#lib/components/ui/chart/chart-container.svelte';
	import { formatBytes, formatPercent, formatRate } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		title,
		data,
		series,
		format = 'number',
		max,
		range = '1h',
		empty
	}: {
		title: string;
		data: readonly MetricRow[];
		series: readonly MetricSeries[];
		format?: MetricFormat;
		/** Fixed upper bound of the y axis (e.g. 100 for percentages). */
		max?: number;
		range?: string;
		/** Shown in its place when there is no sample. */
		empty?: string;
	} = $props();

	// LayerChart renders inline style attributes during SSR, which the CSP forbids; drawing the chart
	// after mount sets them through the CSSOM instead.
	// The chart library is fetched with the first chart a page draws, never with the page itself.
	let mounted = $state(false);
	let chart = $state<Promise<typeof import('./MetricArea.svelte').default>>(new Promise(() => {}));
	onMount(() => {
		mounted = true;
		chart = import('./MetricArea.svelte').then((mod) => mod.default);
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
	const rows = $derived(data.map(dated));
	// Fixed 2-digit clock for a day or less; date + hour for longer ranges (UTC like the rest of the UI).
	const axisFormat = $derived((d: Date) => {
		const p = (n: number) => String(n).padStart(2, '0');
		const time = `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
		const day = `${p(d.getUTCDate())}.${p(d.getUTCMonth() + 1)}`;
		// one point a day from 90 days on
		if (range === '90d' || range === '365d') return day;
		return range === '1h' || range === '24h' ? time : `${day} ${time}`;
	});
</script>

<ChartContainer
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
		<div
			class="flex size-full items-center justify-center text-center text-sm text-muted-foreground"
		>
			{empty ?? m.chart_empty()}
		</div>
	{:else}
		{#await chart}
			<Skeleton class="size-full" />
		{:then Area}
			<Area {rows} {series} {fmt} {max} {axisFormat} />
		{/await}
	{/if}
</ChartContainer>
{#if series.length > 1}
	<!-- more than one line: name each, so the colour is never the only way to tell them apart -->
	<ul
		class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground"
		data-testid="chart-legend"
	>
		{#each series as s (s.key)}
			<li class="flex items-center gap-1.5">
				<svg class="size-2.5 shrink-0" viewBox="0 0 10 10" aria-hidden="true">
					<circle cx="5" cy="5" r="5" fill={s.color} />
				</svg>
				{s.label}
			</li>
		{/each}
	</ul>
{/if}
