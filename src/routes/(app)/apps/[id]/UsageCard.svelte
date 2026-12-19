<script lang="ts">
	import { track } from '#lib/loading.svelte.js';
	import { rangeOptions } from '#lib/ranges.js';
	// CPU and memory of the app over the last hour, day or week (all its processes together).
	import { onMount } from 'svelte';
	import MetricChart, { type MetricRow } from '#lib/components/app/MetricChart.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SegmentedControl from '#lib/components/app/SegmentedControl.svelte';
	import { USAGE_RANGES, type UsageRange } from '#lib/app-usage.js';
	import * as m from '#lib/paraglide/messages.js';

	let { appId }: { appId: string } = $props();

	let range = $state<UsageRange>('24h');
	let points = $state<MetricRow[] | null>(null);

	async function load(r: UsageRange): Promise<void> {
		points = null;
		const res = await track(fetch(`/api/apps/${encodeURIComponent(appId)}/usage?range=${r}`));
		points = res.ok ? ((await res.json()) as { points: MetricRow[] }).points : [];
	}
	onMount(() => void load(range));
</script>

<SectionCard title={m.usage_title()} description={m.usage_desc()} layout="stack">
	{#snippet tools()}
		<SegmentedControl
			label={m.server_range_label()}
			value={range}
			options={rangeOptions(USAGE_RANGES)}
			onchange={(r: UsageRange) => {
				range = r;
				void load(r);
			}}
		/>
	{/snippet}
	<div data-testid="app-usage" class="flex min-w-0 flex-col gap-4">
		{#if points === null}
			<Muted>{m.usage_loading()}</Muted>
		{:else if points.length === 0}
			<Muted>{m.usage_empty()}</Muted>
		{:else}
			<MetricChart
				title={m.apps_kv_cpu()}
				data={points}
				series={[{ key: 'cpu', label: m.apps_kv_cpu(), color: 'var(--chart-1)' }]}
				format="percent"
				{range}
			/>
			<MetricChart
				title={m.apps_kv_memory()}
				data={points}
				series={[{ key: 'mem', label: m.apps_kv_memory(), color: 'var(--chart-2)' }]}
				format="bytes"
				{range}
			/>
		{/if}
	</div>
</SectionCard>
