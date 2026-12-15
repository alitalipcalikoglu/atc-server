<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { untrack } from 'svelte';
	import * as m from '#lib/paraglide/messages.js';
	import type { UpdatesData } from '#lib/server/update-view.js';
	import ReleasesCard from './ReleasesCard.svelte';
	import SourceCard from './SourceCard.svelte';
	import UpdateDialog from './UpdateDialog.svelte';
	import UpdateStatusCard from './UpdateStatusCard.svelte';
	import CardGrid from '#lib/components/app/CardGrid.svelte';

	let { data }: { data: UpdatesData } = $props();

	let runId = $state<string | null>(null);
	let title = $state(m.selfupdate_progress_title());
	let resumed = false;

	function follow(id: string, switching = false): void {
		title = switching ? m.selfupdate_switch_progress_title() : m.selfupdate_progress_title();
		runId = id;
	}

	// a run still going when the page loads (the panel restarted under it) is followed again;
	// a run this tab started itself is already followed with its own title
	$effect(() => {
		const last = data.last;
		if (resumed || runId !== null || last?.status !== 'running') return;
		untrack(() => {
			resumed = true;
			follow(last.id);
		});
	});
</script>

<UpdateStatusCard {data} onrun={(id: string) => follow(id)} />
<CardGrid>
	<ReleasesCard {data} onrun={(id: string) => follow(id, true)} />
	<SourceCard {data} />
</CardGrid>
<UpdateDialog bind:updateId={runId} {title} onfinish={() => void invalidateAll()} />
