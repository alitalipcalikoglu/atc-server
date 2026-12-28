<script lang="ts" generics="T extends string">
	import { tabsShown } from '#lib/may-change.js';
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
		children,
		buttons
	}: {
		tabs: readonly T[];
		labels: Record<T, () => string>;
		/** The tab the loaded data belongs to. */
		value: T;
		/** For a page that keeps more than the tab in its URL. */
		onselect?: (tab: T) => void;
		children: Snippet<[T]>;
		/** Controls at the right end of the tab row, shown on every tab (e.g. an app's process buttons). */
		buttons?: Snippet;
	} = $props();
	const shown = $derived(tabsShown(tabs));
</script>

<!-- the tab bar; a page with `buttons` shows them at the right end of its row -->
{#snippet list()}
	<TabList>
		{#each shown as t (t)}
			<Tabs.Trigger value={t} class="tap">{labels[t]()}</Tabs.Trigger>
		{/each}
	</TabList>
{/snippet}

<!--
	The bar shows the tab of the loaded data and nothing else: the choice is only asked for. Given as
	a plain value the bar switched by itself, so a navigation that was refused (text not saved) left
	the chosen tab marked over an empty panel, and the focus coming back from the question chose it
	again. For the same reason a tab is chosen with a click, Enter or Space and not by the focus
	landing on it: a tab here loads a page.
-->
<Tabs.Root
	activationMode="manual"
	bind:value={
		() => value,
		(v: string) => {
			const tab = tabs.find((t) => t === v);
			if (tab && tab !== value) onselect(tab);
		}
	}
>
	{#if buttons}
		<div class="flex min-w-0 flex-wrap items-center justify-between gap-2">
			{#if shown.length > 1}{@render list()}{/if}
			<div class="ml-auto flex items-center gap-2" data-testid="tab-buttons">
				{@render buttons()}
			</div>
		</div>
	{:else}
		{#if shown.length > 1}{@render list()}{/if}
	{/if}
	{#each tabs as t (t)}
		<Tabs.Content value={t} class="flex flex-col gap-section">
			{#if value === t}{@render children(t)}{/if}
		</Tabs.Content>
	{/each}
</Tabs.Root>
