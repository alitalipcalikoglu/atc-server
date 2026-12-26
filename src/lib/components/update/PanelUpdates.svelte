<script lang="ts">
	// The panel's own update: status, run and its progress dialog. Settings › Updates shows it whole;
	// the panel home's dialog shows the status part only (`full` false). It posts to /settings.
	import { invalidateAll } from '$app/navigation';
	import { untrack } from 'svelte';
	import * as m from '#lib/paraglide/messages.js';
	import type { UpdatesData } from '#lib/server/panel/update-view.js';
	import ReleasesCard from '#lib/components/update/ReleasesCard.svelte';
	import SourceCard from '#lib/components/update/SourceCard.svelte';
	import UpdateDialog from '#lib/components/update/UpdateDialog.svelte';
	import UpdateStatusCard from '#lib/components/update/UpdateStatusCard.svelte';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import type { RefreshScope } from '#lib/refresh.js';

	let {
		data,
		full = true,
		refreshScope
	}: { data: UpdatesData; full?: boolean; refreshScope?: RefreshScope } = $props();

	let runId = $state<string | null>(null);
	let title = $state(m.selfupdate_progress_title());
	let resumed = false;

	function follow(id: string, switching = false): void {
		title = switching ? m.selfupdate_switch_progress_title() : m.selfupdate_progress_title();
		runId = id;
		// followed once: closing the dialog keeps it closed (the status card brings it back)
		resumed = true;
	}

	// a run still going when the page loads (the panel restarted under it) is followed again;
	// a run this tab started itself is already followed with its own title
	$effect(() => {
		const last = data.last;
		if (resumed || runId !== null || last?.status !== 'running') return;
		untrack(() => follow(last.id));
	});
</script>

<UpdateStatusCard {data} onrun={(id: string) => follow(id)} />
{#if full}
	<CardGrid>
		<ReleasesCard {data} {refreshScope} onrun={(id: string) => follow(id, true)} />
		<SourceCard {data} />
	</CardGrid>
{/if}
<UpdateDialog bind:updateId={runId} {title} onfinish={() => void invalidateAll()} />
