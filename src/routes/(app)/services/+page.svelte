<script lang="ts">
	import { goto } from '$app/navigation';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import AgentDownAlert from '#lib/components/app/AgentDownAlert.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import JournalTab from './JournalTab.svelte';
	import ProcessesTab from './ProcessesTab.svelte';
	import ServicesTab from './ServicesTab.svelte';
	import SystemUpdates from '#lib/components/system/SystemUpdates.svelte';
	import type { PageProps } from './$types';
	import PageTabs from '#lib/components/app/PageTabs.svelte';

	let { data }: PageProps = $props();

	const PROCESS_LIMIT = 100;
	const tabLabels = {
		services: m.services_tab_services,
		processes: m.services_tab_processes,
		journal: m.services_tab_journal,
		updates: m.services_tab_updates
	};

	function navigate(params: Record<string, string>): void {
		void goto(`?${new SvelteURLSearchParams(params).toString()}`, { reset: false });
	}
</script>

<PageTitle section={`${tabLabels[data.tab]()} · ${m.nav_services()}`} />

<PageHeader title={m.nav_services()} />

<PageTabs
	tabs={['services', 'processes', 'journal', 'updates'] as const}
	labels={tabLabels}
	value={data.tab}
	onselect={(v: string) => navigate({ tab: v })}
>
	{#if !data.agentUp}
		<AgentDownAlert path={data.socketPath} />
	{:else if data.loadError}
		<FormError title={m.services_load_failed()} message={data.loadError} />
	{:else}
		{#if data.tab === 'services' && data.services}
			<ServicesTab services={data.services} />
		{:else if data.tab === 'processes' && data.processes}
			<ProcessesTab
				processes={data.processes}
				sort={data.sort}
				order={data.order}
				limit={PROCESS_LIMIT}
			/>
		{:else if data.tab === 'journal' && data.journal}
			<JournalTab
				filter={data.filter}
				entries={data.journal.entries}
				cursor={data.journal.cursor}
				journalBytes={data.journalBytes}
			/>
		{:else if data.tab === 'updates' && data.updates}
			<SystemUpdates
				refreshScope="services"
				updates={data.updates}
				upgradeJobId={data.upgradeJobId}
			/>
		{/if}
	{/if}
</PageTabs>
