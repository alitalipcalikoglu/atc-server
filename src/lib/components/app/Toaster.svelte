<script lang="ts">
	import { Toaster as Sonner } from 'svelte-sonner';

	let { theme = 'light' }: { theme?: 'light' | 'dark' } = $props();
</script>

<Sonner {theme} closeButton class="toaster group" />
