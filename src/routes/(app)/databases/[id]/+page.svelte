<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import TabList from '#lib/components/app/TabList.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { dbStateTone, type ActiveDatabase, engineTitle } from '#lib/databases.js';
	import { dbStateLabel } from '#lib/databases-labels.js';
	import * as m from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import type { ResolvablePath } from '#lib/paths.js';
	import DatabaseDialogs from '../DatabaseDialogs.svelte';
	import ConnectionTab from './ConnectionTab.svelte';
	import DumpsTab from './DumpsTab.svelte';
	import OverviewTab from './OverviewTab.svelte';
	import SettingsTab from './SettingsTab.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const tabs = ['overview', 'connection', 'dumps', 'settings'] as const;
	const tabLabels = {
		overview: m.db_tab_overview,
		connection: m.db_tab_connection,
		dumps: m.db_tab_dumps,
		settings: m.db_tab_settings
	};
	let active = $state<ActiveDatabase>(null);
	const d = $derived(data.database);

	function selectTab(tab: string): void {
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- same-page query change
		void goto(`?${new SvelteURLSearchParams({ tab }).toString()}`, { reset: false });
	}
</script>

<PageTitle section={`${d.name} · ${tabLabels[data.tab]()} · ${m.nav_databases()}`} />

<PageHeader title={d.name} back={resolve(localizeHref('/databases') as ResolvablePath)}>
	{#snippet badges()}
		{engineTitle(d.engine, d.image)}
		<span data-testid="database-state" data-state={d.state ?? 'missing'}>
			<StatusBadge tone={dbStateTone(d.state)} text={dbStateLabel(d.state)} />
		</span>
	{/snippet}
</PageHeader>

<Tabs.Root value={data.tab} onValueChange={selectTab}>
	<TabList>
		{#each tabs as t (t)}
			<Tabs.Trigger value={t} class="tap">{tabLabels[t]()}</Tabs.Trigger>
		{/each}
	</TabList>
	{#each tabs as t (t)}
		<Tabs.Content value={t} class="flex flex-col gap-section">
			{#if data.tab === t}
				{#if t === 'overview'}
					<OverviewTab database={d} overview={data.overview} bind:active />
				{:else if t === 'connection'}
					{#if data.connection}
						<ConnectionTab info={data.connection} />
					{/if}
				{:else if t === 'dumps'}
					<DumpsTab database={d} dumps={data.dumps} total={data.dumpsTotal} />
				{:else}
					<SettingsTab database={d} bind:active />
				{/if}
			{/if}
		</Tabs.Content>
	{/each}
</Tabs.Root>

<DatabaseDialogs bind:active />
