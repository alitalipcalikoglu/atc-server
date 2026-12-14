<script lang="ts">
	import type { Component, Snippet } from 'svelte';

	let {
		icon: Icon,
		title,
		description,
		action
	}: {
		icon?: Component<{ class?: string }>;
		title: string;
		description?: string;
		action?: Snippet;
	} = $props();
</script>

<div class="flex flex-col items-center gap-3 px-4 py-10 text-center">
	{#if Icon}
		<Icon class="size-8 text-muted-foreground" />
	{/if}
	<div class="text-base font-medium">{title}</div>
	{#if description}
		<p class="max-w-md text-sm text-muted-foreground">{description}</p>
	{/if}
	{#if action}
		<div>{@render action()}</div>
	{/if}
</div>
