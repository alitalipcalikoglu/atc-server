<script lang="ts">
	import { RangeHistory } from '#lib/range-history.svelte.js';
	import { rangeOptions } from '#lib/ranges.js';
	// CPU and memory over the last hour, day or week of an app (all its processes together) or a
	// container; `source` is the history endpoint, asked with `?range=`.
	import { onMount } from 'svelte';
	import HistoryCharts from '#lib/components/usage/HistoryCharts.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SegmentedControl from '#lib/components/app/SegmentedControl.svelte';
	import { USAGE_RANGES, type UsageRange } from '#lib/app-usage.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		source,
		description,
		empty
	}: {
		source: string;
		/** What is measured (an app's processes added up, a container). */
		description: string;
		/** Shown when the range has no sample. */
		empty: string;
	} = $props();

	const history = new RangeHistory<UsageRange>('24h');
	onMount(() => {
		void history.load(source, history.range);
		return history.watch();
	});
</script>

<SectionCard title={m.usage_title()} {description} layout="stack">
	{#snippet tools()}
		<RefreshButton onrefresh={() => history.again()} />
		<SegmentedControl
			label={m.server_range_label()}
			value={history.range}
			options={rangeOptions(USAGE_RANGES)}
			onchange={(r: UsageRange) => void history.load(source, r)}
		/>
	{/snippet}
	<div data-testid="usage-history">
		<HistoryCharts
			shown={history.shown}
			loading={history.loading}
			failed={history.failed}
			{empty}
			charts={[
				{ key: 'cpu', label: m.apps_kv_cpu(), format: 'percent', color: 'var(--chart-1)' },
				{ key: 'mem', label: m.apps_kv_memory(), format: 'bytes', color: 'var(--chart-2)' }
			]}
		/>
	</div>
</SectionCard>
