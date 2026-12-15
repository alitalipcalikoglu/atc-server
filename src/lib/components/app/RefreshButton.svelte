<script lang="ts">
	// "Yenile" for lists whose data goes stale: an icon button that reloads the page data and
	// shows the spinner meanwhile. Icon only everywhere; the label is the accessible name.
	import { invalidateAll } from '$app/navigation';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import * as m from '#lib/paraglide/messages.js';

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
	size="icon"
	class="tap"
	loading={refreshing}
	aria-label={m.action_refresh()}
	title={m.action_refresh()}
	onclick={refresh}
>
	{#if !refreshing}<RefreshCwIcon />{/if}
</LoadingButton>
