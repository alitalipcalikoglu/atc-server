<script lang="ts">
	// Card header of a record list or an overview card: title with its badges on one row, the
	// description under it, and the header actions at the end of the title row in the standard order
	// (search box, refresh, add, then the record's verbs). On phones the actions drop under the
	// description, full width.
	import type { Snippet } from 'svelte';
	import * as Card from '#lib/components/ui/card/index.js';

	let {
		title,
		description,
		badges,
		children
	}: { title: string; description?: string; badges?: Snippet; children?: Snippet } = $props();
</script>

<Card.Header>
	<Card.Title>
		{#if badges}
			<div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
				<h2>{title}</h2>
				{@render badges()}
			</div>
		{:else}
			<h2>{title}</h2>
		{/if}
	</Card.Title>
	{#if description}
		<Card.Description class="max-sm:col-start-1 max-sm:row-start-2">{description}</Card.Description>
	{/if}
	{#if children}
		<Card.Action
			class="flex flex-wrap items-center justify-end gap-2 max-sm:col-start-1 max-sm:row-start-3 max-sm:justify-self-stretch"
		>
			{@render children()}
		</Card.Action>
	{/if}
</Card.Header>
