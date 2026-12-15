<script lang="ts">
	// "Yenile" for lists whose data goes stale: reloads the page data and shows the spinner meanwhile.
	import { invalidateAll } from '$app/navigation';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import * as m from '#lib/paraglide/messages.js';

	let { iconOnly = false }: { iconOnly?: boolean } = $props();
	let refreshing = $state(false);

	async function refresh(): Promise<void> {
		refreshing = true;
		try {
			await invalidateAll();
		} finally {
			refreshing = false;
		}
	}
</script>

<LoadingButton
	variant="secondary"
	size={iconOnly ? 'icon' : 'default'}
	class="tap"
	loading={refreshing}
	aria-label={iconOnly ? m.action_refresh() : undefined}
	title={iconOnly ? m.action_refresh() : undefined}
	onclick={refresh}
>
	{#if !refreshing}<RefreshCwIcon />{/if}
	{#if !iconOnly}{refreshing ? m.action_refreshing() : m.action_refresh()}{/if}
</LoadingButton>
