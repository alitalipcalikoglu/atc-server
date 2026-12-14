<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import MoonIcon from '@lucide/svelte/icons/moon';
	import SunIcon from '@lucide/svelte/icons/sun';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as m from '#lib/paraglide/messages.js';

	const current = $derived(page.data.theme);
	const next = $derived(current === 'dark' ? 'light' : 'dark');
	const label = $derived(current === 'dark' ? m.theme_switch_to_light() : m.theme_switch_to_dark());
</script>

<form
	method="POST"
	action="/?/theme"
	use:enhance={() =>
		async ({ result }) => {
			if (result.type === 'redirect' || result.type === 'success') {
				document.documentElement.classList.toggle('dark', next === 'dark');
				await invalidateAll();
			}
		}}
>
	<input type="hidden" name="theme" value={next} />
	<input type="hidden" name="redirect" value={page.url.pathname + page.url.search} />
	<Button type="submit" variant="ghost" size="icon" aria-label={label} title={label}>
		{#if current === 'dark'}
			<SunIcon />
		{:else}
			<MoonIcon />
		{/if}
	</Button>
</form>
