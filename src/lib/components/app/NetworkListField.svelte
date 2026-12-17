<script lang="ts">
	// The networks of a container as a checkbox list. Docker's `host` and `none` cannot be combined
	// with another network, so picking one of them clears the rest and the other way round.
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { toggleNetwork } from '#lib/docker.js';
	import * as m from '#lib/paraglide/messages.js';
	import Muted from '#lib/components/app/Muted.svelte';

	let {
		id,
		networks,
		error,
		value = $bindable([])
	}: {
		id: string;
		networks: readonly string[];
		error?: string;
		value?: string[];
	} = $props();
</script>

<fieldset class="flex min-w-0 flex-col gap-1.5" aria-describedby="{id}-{error ? 'error' : 'help'}">
	<legend class="mb-1.5 text-sm font-medium">{m.docker_field_networks()}</legend>
	<input type="hidden" name="networks" value={value.join(',')} />
	<div class="max-h-56 divide-y overflow-y-auto rounded-md border" data-testid="network-options">
		{#each networks as n, i (n)}
			<div class="relative flex items-center gap-3 px-3">
				<Checkbox
					id="{id}-{i}"
					checked={value.includes(n)}
					onCheckedChange={() => (value = toggleNetwork(value, n))}
				/>
				<Label
					for="{id}-{i}"
					class="tap flex min-h-9 min-w-0 flex-1 items-center font-mono font-normal"
				>
					{n}
				</Label>
			</div>
		{/each}
	</div>
	{#if error}
		<p id="{id}-error" class="text-sm text-destructive">{error}</p>
	{:else}
		<Muted id="{id}-help">{m.docker_field_networks_help()}</Muted>
	{/if}
</fieldset>
