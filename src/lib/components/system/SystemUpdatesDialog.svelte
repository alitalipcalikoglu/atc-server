<script lang="ts">
	// Package updates without leaving the page (panel home, Server › Settings): the Services ›
	// Updates part itself, in a large dialog.
	import DialogLoading from '#lib/components/app/DialogLoading.svelte';
	import ViewDialog from '#lib/components/app/ViewDialog.svelte';
	import SystemUpdates from '#lib/components/system/SystemUpdates.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import type { SystemUpdatesView } from '#lib/server/host/system-updates-view.js';

	let {
		open = $bindable(false),
		view,
		failed = false
	}: {
		open?: boolean;
		/** null while it is asked for (a window whose data comes when it opens). */
		view: SystemUpdatesView | null;
		failed?: boolean;
	} = $props();
</script>

<ViewDialog bind:open title={m.services_tab_updates()} size="lg" testid="updates-dialog">
	<div class="flex min-w-0 flex-col gap-section">
		{#if view}
			<SystemUpdates updates={view.updates} upgradeJobId={view.upgradeJobId} />
		{:else}
			<DialogLoading {failed} />
		{/if}
	</div>
</ViewDialog>
