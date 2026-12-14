<script lang="ts">
	// The content column of every panel page: one left-aligned column next to the sidebar with the
	// same padding and block gap everywhere. Pages add no margins of their own.
	import type { Snippet } from 'svelte';
	let { children }: { children: Snippet } = $props();
</script>

<main class="flex w-full max-w-6xl min-w-0 flex-col gap-section px-4 py-4 md:px-8 md:py-6">
	{@render children()}
</main>
