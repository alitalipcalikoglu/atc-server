<script lang="ts">
	import type { Snippet } from 'svelte';
	import * as Card from '#lib/components/ui/card/index.js';

	let { title, description, children }: { title: string; description?: string; children: Snippet } =
		$props();
</script>

<Card.Root>
	<Card.Header>
		<Card.Title><h1 class="text-xl font-semibold tracking-tight">{title}</h1></Card.Title>
		{#if description}
			<Card.Description>{description}</Card.Description>
		{/if}
	</Card.Header>
	<Card.Content class="flex flex-col gap-4">
		{@render children()}
	</Card.Content>
</Card.Root>
