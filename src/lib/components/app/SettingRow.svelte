<script lang="ts">
	import type { Snippet } from 'svelte';

	let { label, description, control }: { label: string; description?: string; control: Snippet } =
		$props();
</script>

<div class="flex min-w-0 flex-wrap items-center justify-between gap-x-6 gap-y-3 py-3">
	<div class="min-w-0 flex-1 basis-56">
		<div class="text-sm font-medium">{label}</div>
		{#if description}
			<p class="text-sm text-muted-foreground">{description}</p>
		{/if}
	</div>
	<div class="flex min-w-0 items-center gap-2">{@render control()}</div>
</div>
