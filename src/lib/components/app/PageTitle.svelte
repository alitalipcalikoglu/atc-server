<script lang="ts">
	import { page } from '$app/state';
	import * as m from '#lib/paraglide/messages.js';

	let { section }: { section: string } = $props();
	const name = $derived(page.data.appName);
	// a tab may be called what its page is called: "Siteler · Siteler" says it twice
	const once = $derived(
		section
			.split(' · ')
			.filter((part, i, all) => part !== all[i - 1])
			.join(' · ')
	);
</script>

<svelte:head>
	<title>{m.page_title({ section: once, app: name })}</title>
</svelte:head>
