<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import TabList from '#lib/components/app/TabList.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { dbStateKey, dbStateTone, ENGINES, type ActiveDatabase } from '#lib/databases.js';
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
	const key = $derived(dbStateKey(d.state));

	function selectTab(tab: string): void {
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- same-page query change
		void goto(`?${new SvelteURLSearchParams({ tab }).toString()}`, { reset: false });
	}
</script>

<PageTitle section={`${d.name} · ${tabLabels[data.tab]()} · ${m.nav_databases()}`} />

<PageHeader title={d.name} back={resolve(localizeHref('/databases') as ResolvablePath)}>
	{#snippet badges()}
		{ENGINES[d.engine].label}
		<span data-testid="database-state" data-state={d.state ?? 'missing'}>
			<StatusBadge tone={dbStateTone(d.state)} text={dbStateLabel(d.state)} />
		</span>
	{/snippet}
	{#snippet actions()}
		{#if key !== 'missing'}
			<Button
				variant="secondary"
				class="tap"
				onclick={() => (active = { kind: 'restart', database: d })}
			>
				{m.db_restart()}
			</Button>
			{#if key === 'running'}
				<Button
					variant="secondary"
					class="tap"
					onclick={() => (active = { kind: 'stop', database: d })}
				>
					{m.db_stop()}
				</Button>
			{:else}
				<Button
					variant="secondary"
					class="tap"
					onclick={() => (active = { kind: 'start', database: d })}
				>
					{m.db_start()}
				</Button>
			{/if}
		{/if}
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
					<OverviewTab database={d} overview={data.overview} />
				{:else if t === 'connection'}
					{#if data.connection}
						<ConnectionTab info={data.connection} />
					{/if}
				{:else if t === 'dumps'}
					<DumpsTab database={d} dumps={data.dumps} />
				{:else}
					<SettingsTab database={d} bind:active />
				{/if}
			{/if}
		</Tabs.Content>
	{/each}
</Tabs.Root>

<DatabaseDialogs bind:active />
