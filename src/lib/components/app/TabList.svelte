<script lang="ts">
	import type { Snippet } from 'svelte';
	import * as Tabs from '#lib/components/ui/tabs/index.js';

	// One tab bar for every page: wraps on narrow screens and grows with its 36 px triggers,
	// so it never clips or scrolls (a fixed-height list with `overflow-x-auto` grew a scrollbar).
	// Triggers keep a fixed height and their content width: the kit's `h-[calc(100%-1px)] flex-1`
	// breaks once the list wraps to a second row (the rows overlap the content below).
	let { children }: { children: Snippet } = $props();
</script>

<Tabs.List
	class="max-w-full flex-wrap justify-start gap-1 group-data-horizontal/tabs:h-auto [&_[data-slot=tabs-trigger]]:h-9 [&_[data-slot=tabs-trigger]]:flex-none pointer-coarse:[&_[data-slot=tabs-trigger]]:h-10"
>
	{@render children()}
</Tabs.List>
