<script lang="ts">
	// The Journal tab of the Server page: the system journal, filtered by the address.
	import AgentDownAlert from '#lib/components/app/AgentDownAlert.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import type { JournalView } from '#lib/server/host/services-view.js';
	import * as m from '#lib/paraglide/messages.js';
	import JournalTab from './services/JournalTab.svelte';

	let { data }: { data: JournalView } = $props();
</script>

{#if !data.agentUp}
	<AgentDownAlert path={data.socketPath} />
{:else if data.loadError}
	<FormError title={m.services_load_failed()} message={data.loadError} />
{:else if data.journal}
	<JournalTab
		filter={data.filter}
		entries={data.journal.entries}
		cursor={data.journal.cursor}
		journalBytes={data.journalBytes}
	/>
{/if}
