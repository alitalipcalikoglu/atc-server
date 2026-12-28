<script lang="ts">
	// How something is put right, step by step: what to do in which order, the values to copy and the
	// way to the place.
	import ExternalLinkIcon from '@lucide/svelte/icons/external-link';
	import type { Guide } from '#lib/guide.js';
	import CommandBlock from '#lib/components/app/CommandBlock.svelte';
	import { Button } from '#lib/components/ui/button/index.js';

	let { guide }: { guide: Guide } = $props();
</script>

<div class="flex min-w-0 flex-col gap-3 text-sm text-foreground">
	<ol class="flex list-decimal flex-col gap-1.5 pl-5">
		{#each guide.steps as step (step)}<li class="break-words">{step}</li>{/each}
	</ol>
	{#each guide.copies ?? [] as copy (copy.label)}
		<div class="flex min-w-0 flex-col gap-1">
			<span class="font-medium">{copy.label}</span>
			<CommandBlock command={copy.value} label={copy.label} />
		</div>
	{/each}
	{#if guide.links?.length}
		<div class="flex flex-wrap gap-2">
			{#each guide.links as link (link.href)}
				<Button
					variant="secondary"
					class="tap h-auto min-h-9 whitespace-normal"
					href={link.href}
					target={link.external ? '_blank' : undefined}
					rel={link.external ? 'noreferrer' : undefined}
				>
					{link.text}
					{#if link.external}<ExternalLinkIcon aria-hidden="true" />{/if}
				</Button>
			{/each}
		</div>
	{/if}
</div>
