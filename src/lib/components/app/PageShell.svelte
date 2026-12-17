<script lang="ts">
	// The content column of every panel page: one left-aligned column next to the sidebar with the
	// The sidebar's inset around it is the page's `main`. The
	// same padding and block gap everywhere. Pages add no margins of their own.
	import type { Snippet } from 'svelte';
	let { children }: { children: Snippet } = $props();
</script>

<div class="flex w-full min-w-0 flex-col gap-section px-4 py-4 md:px-6 md:py-6 2xl:px-8">
	{@render children()}
</div>
