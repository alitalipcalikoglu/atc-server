<script lang="ts" generics="T extends string">
	// The tab skeleton of every page: the bar, the `?tab=` navigation and one panel per tab. Only the
	// tab whose data has arrived is rendered, so a panel never sees the data of another one.
	import type { Snippet } from 'svelte';
	import { goto } from '$app/navigation';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import TabList from '#lib/components/app/TabList.svelte';

	let {
		tabs,
		labels,
		value,
		onselect = (tab: T) => {
			void goto(`?${new URLSearchParams({ tab }).toString()}`, { reset: false });
		},
		children
	}: {
		tabs: readonly T[];
		labels: Record<T, () => string>;
		/** The tab the loaded data belongs to. */
		value: T;
		/** For a page that keeps more than the tab in its URL. */
		onselect?: (tab: T) => void;
		children: Snippet<[T]>;
	} = $props();
</script>

<Tabs.Root
	{value}
	onValueChange={(v: string) => {
		const tab = tabs.find((t) => t === v);
		if (tab) onselect(tab);
	}}
>
	<TabList>
		{#each tabs as t (t)}
			<Tabs.Trigger value={t} class="tap">{labels[t]()}</Tabs.Trigger>
		{/each}
	</TabList>
	{#each tabs as t (t)}
		<Tabs.Content value={t} class="flex flex-col gap-section">
			{#if value === t}{@render children(t)}{/if}
		</Tabs.Content>
	{/each}
</Tabs.Root>
