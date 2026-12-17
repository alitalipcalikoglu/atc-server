<script lang="ts">
	// A titled group of related fields inside a long form; the fields sit in a one- or two-column grid.
	// Wrap a field in `<div class="sm:col-span-2">` to give it the full width of a two-column group.
	import type { Snippet } from 'svelte';
	import Muted from '#lib/components/app/Muted.svelte';

	let {
		id,
		title,
		description,
		cols = 2,
		children
	}: {
		id: string;
		title: string;
		description?: string;
		cols?: 1 | 2;
		children: Snippet;
	} = $props();
</script>

<section
	role="group"
	aria-labelledby="{id}-title"
	class="flex min-w-0 flex-col gap-3 not-first-of-type:border-t not-first-of-type:pt-6"
>
	<div class="flex flex-col gap-1">
		<h3 id="{id}-title" class="text-sm font-medium">{title}</h3>
		{#if description}
			<Muted>{description}</Muted>
		{/if}
	</div>
	<div class={['grid min-w-0 gap-4', cols === 2 && 'sm:grid-cols-2']}>
		{@render children()}
	</div>
</section>
