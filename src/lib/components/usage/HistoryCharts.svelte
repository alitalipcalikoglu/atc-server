<script lang="ts">
	// One chart per measurement over the same time range. The charts keep their place and size while
	// they load, have nothing to show or change to another range.
	import MetricChart, {
		type MetricFormat,
		type MetricRow
	} from '#lib/components/app/MetricChart.svelte';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';

	let {
		shown,
		loading,
		empty,
		charts
	}: {
		shown: { points: MetricRow[]; range: string } | null;
		loading: boolean;
		/** Shown in the charts' place when the range has no sample. */
		empty: string;
		charts: readonly {
			key: string;
			label: string;
			format: MetricFormat;
			color: string;
			max?: number;
		}[];
	} = $props();
</script>

<div
	class={['flex min-w-0 flex-col gap-4 transition-opacity', loading && shown && 'opacity-60']}
	aria-busy={loading}
	data-testid="history-charts"
	data-range={shown?.range}
>
	{#each charts as c (c.key)}
		{#if shown}
			<MetricChart
				title={c.label}
				data={shown.points}
				series={[{ key: c.key, label: c.label, color: c.color }]}
				format={c.format}
				max={c.max}
				range={shown.range}
				{empty}
			/>
		{:else}
			<Skeleton class="h-56 w-full" />
		{/if}
	{/each}
</div>
