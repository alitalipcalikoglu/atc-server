<script lang="ts">
	import { goto } from '$app/navigation';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import TabList from '#lib/components/app/TabList.svelte';
	import AgentDownAlert from '#lib/components/app/AgentDownAlert.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import SudoNotice from '#lib/components/app/SudoNotice.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import JournalTab from './JournalTab.svelte';
	import ProcessesTab from './ProcessesTab.svelte';
	import ServicesTab from './ServicesTab.svelte';
	import UpdatesTab from './UpdatesTab.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const PROCESS_LIMIT = 100;
	const tabLabels = {
		services: m.services_tab_services,
		processes: m.services_tab_processes,
		journal: m.services_tab_journal,
		updates: m.services_tab_updates
	};

	function navigate(params: Record<string, string>): void {
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- same-page query change
		void goto(`?${new SvelteURLSearchParams(params).toString()}`, { reset: false });
	}

	// the sudo notice only matters where there are system-changing actions
	const needsSudo = $derived(data.tab !== 'journal');
</script>

<PageTitle section={`${tabLabels[data.tab]()} · ${m.nav_services()}`} />

<PageHeader title={m.nav_services()} />

{#snippet body()}
	{#if !data.agentUp}
		<AgentDownAlert path={data.socketPath} />
	{:else if data.loadError}
		<FormError title={m.services_load_failed()} message={data.loadError} />
	{:else}
		{#if needsSudo}
			<SudoNotice active={data.sudo} />
		{/if}
		{#if data.tab === 'services' && data.services}
			<ServicesTab services={data.services} />
		{:else if data.tab === 'processes' && data.processes}
			<ProcessesTab
				processes={data.processes}
				sort={data.sort}
				limit={PROCESS_LIMIT}
				onsort={(s: 'cpu' | 'mem') => navigate({ tab: 'processes', sort: s })}
			/>
		{:else if data.tab === 'journal' && data.journal}
			<JournalTab
				filter={data.filter}
				entries={data.journal.entries}
				cursor={data.journal.cursor}
			/>
		{:else if data.tab === 'updates' && data.updates}
			<UpdatesTab updates={data.updates} upgradeJobId={data.upgradeJobId} />
		{/if}
	{/if}
{/snippet}

<Tabs.Root value={data.tab} onValueChange={(v: string) => navigate({ tab: v })}>
	<TabList>
		{#each ['services', 'processes', 'journal', 'updates'] as const as t (t)}
			<Tabs.Trigger value={t} class="tap">{tabLabels[t]()}</Tabs.Trigger>
		{/each}
	</TabList>

	{#each ['services', 'processes', 'journal', 'updates'] as const as t (t)}
		<Tabs.Content value={t} class="flex flex-col gap-section">
			{#if data.tab === t}
				{@render body()}
			{/if}
		</Tabs.Content>
	{/each}
</Tabs.Root>
