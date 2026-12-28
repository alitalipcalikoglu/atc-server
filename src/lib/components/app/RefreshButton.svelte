<script lang="ts">
	// "Yenile" of a card whose data goes stale: drops the server caches of the card's scope
	// (POST /api/refresh), then refetches only the page data behind that card (`scope`, see
	// src/lib/refresh.ts) or runs the card's own loader (`onrefresh`); the layout data is never
	// fetched again. Spinner while it runs.
	import { invalidate, invalidateAll } from '$app/navigation';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { bustCaches } from '#lib/bust-caches.js';
	import { REFRESH, type RefreshScope } from '#lib/refresh.js';

	let { scope, onrefresh }: { scope?: RefreshScope; onrefresh?: () => Promise<void> } = $props();
	let refreshing = $state(false);

	async function refresh(): Promise<void> {
		refreshing = true;
		try {
			if (onrefresh) await onrefresh();
			else if (scope) {
				await bustCaches(scope);
				await invalidate(REFRESH[scope]);
			} else await invalidateAll();
		} finally {
			refreshing = false;
		}
	}
</script>

<HeaderIconButton
	look
	label={m.action_refresh()}
	icon={RefreshCwIcon}
	loading={refreshing}
	onclick={refresh}
/>
