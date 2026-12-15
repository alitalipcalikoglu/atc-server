<script lang="ts">
	import { Toaster as Sonner } from 'svelte-sonner';

	let { theme = 'light' }: { theme?: 'light' | 'dark' } = $props();
</script>

<!-- offset keeps the toasts clear of the job tray button in the corner -->
<Sonner {theme} closeButton offset="4.5rem" class="toaster group" />
