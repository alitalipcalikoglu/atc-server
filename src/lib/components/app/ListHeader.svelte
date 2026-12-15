<script lang="ts">
	// Card header of a record list: title, description and the header actions (search box, refresh)
	// at the end of the title row; on phones the actions drop under the description, full width.
	import type { Snippet } from 'svelte';
	import * as Card from '#lib/components/ui/card/index.js';

	let {
		title,
		description,
		children
	}: { title: string; description?: string; children?: Snippet } = $props();
</script>

<Card.Header>
	<Card.Title><h2>{title}</h2></Card.Title>
	{#if description}
		<Card.Description class="max-sm:col-start-1 max-sm:row-start-2">{description}</Card.Description>
	{/if}
	{#if children}
		<Card.Action class="max-sm:col-start-1 max-sm:row-start-3 max-sm:justify-self-stretch">
			{@render children()}
		</Card.Action>
	{/if}
</Card.Header>
