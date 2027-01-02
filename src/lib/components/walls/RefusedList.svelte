<script lang="ts">
	// What was refused in the last day, each a click away from the list of what is allowed.
	import PlusIcon from '@lucide/svelte/icons/plus';
	import { Button } from '#lib/components/ui/button/index.js';
	import Muted from '#lib/components/app/Muted.svelte';
	import * as m from '#lib/paraglide/messages.js';

	let {
		items,
		onadd
	}: { items: readonly { value: string; label: string }[]; onadd: (value: string) => void } =
		$props();
</script>

{#if items.length}
	<div class="flex min-w-0 flex-col gap-2" data-testid="walls-refused">
		<Muted>{m.egress_refused()}</Muted>
		<div class="flex flex-wrap gap-2">
			{#each items.slice(0, 20) as r (r.value)}
				<Button
					variant="outline"
					size="sm"
					class="tap"
					title={m.egress_refused_add({ address: r.label })}
					aria-label={m.egress_refused_add({ address: r.label })}
					onclick={() => onadd(r.value)}
				>
					<PlusIcon aria-hidden="true" />{r.label}
				</Button>
			{/each}
		</div>
	</div>
{/if}
