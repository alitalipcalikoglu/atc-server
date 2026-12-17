<script lang="ts">
	import type { Snippet } from 'svelte';
	import Muted from '#lib/components/app/Muted.svelte';

	let {
		label,
		description,
		badge,
		control
	}: {
		label: string;
		description?: string;
		/** Status badges, shown right after the label (never at the row end). */
		badge?: Snippet;
		control: Snippet;
	} = $props();
</script>

<div class="flex min-w-0 flex-wrap items-center justify-between gap-x-6 gap-y-3 py-3">
	<div class="min-w-0 flex-1 basis-56">
		<div class="flex min-w-0 flex-wrap items-center gap-2 text-sm font-medium">
			{label}
			{#if badge}{@render badge()}{/if}
		</div>
		{#if description}
			<Muted>{description}</Muted>
		{/if}
	</div>
	<div class="flex min-w-0 items-center gap-2">{@render control()}</div>
</div>
