<script lang="ts">
	// Compact search box for a card header: visually hidden label, search icon, clears with Escape.
	import SearchIcon from '@lucide/svelte/icons/search';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';

	let {
		id,
		name = 'q',
		label,
		value = $bindable('')
	}: { id: string; name?: string; label: string; value?: string } = $props();
</script>

<div class="relative min-w-0 flex-1 basis-40 sm:w-64 sm:flex-none">
	<Label for={id} class="sr-only">{label}</Label>
	<SearchIcon
		class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
		aria-hidden="true"
	/>
	<Input {id} {name} type="search" class="tap pl-8" placeholder={label} bind:value />
</div>
