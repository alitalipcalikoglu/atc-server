<script lang="ts">
	// Logo and name of the panel; both lead to the home page.
	import ServerIcon from '@lucide/svelte/icons/server';
	import { href } from '#lib/href.js';

	let {
		name,
		icon = true
	}: {
		name: string;
		icon?: boolean;
	} = $props();
</script>

<a
	href={href('/')}
	class="tap flex h-9 min-w-0 items-center gap-2 rounded-md px-2 text-base font-semibold"
	data-testid="brand"
	draggable="false"
>
	{#if icon}<ServerIcon class="size-5 shrink-0" aria-hidden="true" />{/if}
	<span class="truncate">{name}</span>
</a>
