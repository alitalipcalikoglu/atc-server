<script lang="ts">
	import type { Snippet } from 'svelte';

	let { children, cols = 2 }: { children: Snippet; cols?: 2 | 3 } = $props();
</script>

<div
	class={[
		'grid grid-cols-1 gap-section',
		cols === 3 ? 'md:grid-cols-2 xl:grid-cols-3' : 'lg:grid-cols-2'
	]}
>
	{@render children()}
</div>
