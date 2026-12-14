<script lang="ts">
	import { page } from '$app/state';
	import * as m from '#lib/paraglide/messages.js';

	let { section }: { section: string } = $props();
	const name = $derived(page.data.appName);
</script>

<svelte:head>
	<title>{m.page_title({ section, app: name })}</title>
</svelte:head>
