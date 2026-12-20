<script lang="ts">
	// The server's services, processes, journal and package updates: four views under one tab.
	import * as m from '#lib/paraglide/messages.js';
	import { viewLabels } from './service-views.js';
	import { goto } from '$app/navigation';
	import AgentDownAlert from '#lib/components/app/AgentDownAlert.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import PageTabs from '#lib/components/app/PageTabs.svelte';
	import SystemUpdates from '#lib/components/system/SystemUpdates.svelte';
	import type { ServicesView } from '#lib/server/services-view.js';
	import JournalTab from './services/JournalTab.svelte';
	import ProcessesTab from './services/ProcessesTab.svelte';
	import ServiceList from './services/ServiceList.svelte';

	let { data }: { data: ServicesView } = $props();
</script>

<PageTabs
	tabs={['services', 'processes', 'journal', 'updates'] as const}
	labels={viewLabels}
	value={data.view}
	onselect={(view: string) => void goto(`?tab=services&view=${view}`, { reset: false })}
>
	{#if !data.agentUp}
		<AgentDownAlert path={data.socketPath} />
	{:else if data.loadError}
		<FormError title={m.services_load_failed()} message={data.loadError} />
	{:else}
		{#if data.view === 'services' && data.services}
			<ServiceList services={data.services} />
		{:else if data.view === 'processes' && data.processes}
			<ProcessesTab
				processes={data.processes}
				sort={data.sort}
				order={data.order}
				limit={data.processLimit}
			/>
		{:else if data.view === 'journal' && data.journal}
			<JournalTab
				filter={data.filter}
				entries={data.journal.entries}
				cursor={data.journal.cursor}
				journalBytes={data.journalBytes}
			/>
		{:else if data.view === 'updates' && data.updates}
			<SystemUpdates
				refreshScope="services"
				updates={data.updates}
				upgradeJobId={data.upgradeJobId}
			/>
		{/if}
	{/if}
</PageTabs>
