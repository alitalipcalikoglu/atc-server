<script lang="ts">
	// Package updates without leaving the page (panel home, Server › Settings): the Services ›
	// Updates part itself, in a large dialog.
	import ViewDialog from '#lib/components/app/ViewDialog.svelte';
	import SystemUpdates from '#lib/components/system/SystemUpdates.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import type { SystemUpdatesView } from '#lib/server/system-updates-view.js';

	let { open = $bindable(false), view }: { open?: boolean; view: SystemUpdatesView } = $props();
</script>

<ViewDialog bind:open title={m.services_tab_updates()} size="lg" testid="updates-dialog">
	<div class="flex min-w-0 flex-col gap-section">
		<SystemUpdates updates={view.updates} upgradeJobId={view.upgradeJobId} />
	</div>
</ViewDialog>
