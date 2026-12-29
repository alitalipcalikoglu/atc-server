<script lang="ts">
	import ViewDialog from '#lib/components/app/ViewDialog.svelte';
	import type { Unpruned } from '#lib/docker.js';
	import * as m from '#lib/paraglide/messages.js';

	// What the last clean-up could not delete, and why; it opens once the clean-up's own window is gone.
	let { left = $bindable([]) }: { left?: Unpruned[] } = $props();
</script>

<ViewDialog
	bind:open={() => left.length > 0, (open) => !open && (left = [])}
	title={m.docker_prune_failed_title()}
	description={m.docker_prune_failed_description()}
	testid="prune-failed"
>
	<ul class="flex max-h-[60vh] min-w-0 flex-col gap-3 overflow-y-auto text-sm">
		{#each left as r (r)}
			<li class="min-w-0">
				<p class="font-medium wrap-anywhere">{r.what}</p>
				<p class="font-mono wrap-anywhere text-muted-foreground">{r.reason}</p>
			</li>
		{/each}
	</ul>
</ViewDialog>
