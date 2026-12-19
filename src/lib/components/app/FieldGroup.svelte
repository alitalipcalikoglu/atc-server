<script lang="ts">
	// A titled group of related fields inside a long form; the fields sit in a one- or two-column grid.
	// Wrap a field in `<div class="sm:col-span-2">` to give it the full width of a two-column group.
	// With `card` the group is its own card (a settings page that shows each group side by side).
	import type { Snippet } from 'svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';

	let {
		id,
		title,
		description,
		cols = 2,
		card = false,
		children
	}: {
		id: string;
		title: string;
		description?: string;
		cols?: 1 | 2;
		card?: boolean;
		children: Snippet;
	} = $props();
</script>

{#snippet fields()}
	<div class={['grid min-w-0 gap-4', cols === 2 && 'sm:grid-cols-2']}>
		{@render children()}
	</div>
{/snippet}

{#if card}
	<SectionCard {title} {description} data-testid={id}>
		{@render fields()}
	</SectionCard>
{:else}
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
		{@render fields()}
	</section>
{/if}
