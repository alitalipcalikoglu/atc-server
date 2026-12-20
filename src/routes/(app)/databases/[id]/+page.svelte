<script lang="ts">
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { dbStateTone, type ActiveDatabase, engineTitle } from '#lib/databases.js';
	import { dbStateLabel } from '#lib/databases-labels.js';
	import * as m from '#lib/paraglide/messages.js';
	import DatabaseDialogs from '../DatabaseDialogs.svelte';
	import ConnectionTab from './ConnectionTab.svelte';
	import DumpsTab from './DumpsTab.svelte';
	import OverviewTab from './OverviewTab.svelte';
	import SettingsTab from './SettingsTab.svelte';
	import type { PageProps } from './$types';
	import PageTabs from '#lib/components/app/PageTabs.svelte';
	import { href } from '#lib/href.js';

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
</script>

<PageTitle section={`${d.name} · ${tabLabels[data.tab]()} · ${m.nav_databases()}`} />

<PageHeader title={d.name} back={href('/databases')}>
	{#snippet badges()}
		{engineTitle(d.engine, d.image)}
		<span data-testid="database-state" data-state={d.state ?? 'missing'}>
			<StatusBadge tone={dbStateTone(d.state)} text={dbStateLabel(d.state)} />
		</span>
		{#if d.imageUpdate}
			<StatusBadge tone="info" text={m.docker_image_update()} />
		{/if}
	{/snippet}
</PageHeader>

<PageTabs {tabs} labels={tabLabels} value={data.tab}>
	{#snippet children(t: keyof typeof tabLabels)}
		{#if t === 'overview'}
			<OverviewTab database={d} overview={data.overview} bind:active />
		{:else if t === 'connection'}
			{#if data.connection}
				<ConnectionTab id={data.database.id} info={data.connection} />
			{/if}
		{:else if t === 'dumps'}
			<DumpsTab database={d} dumps={data.dumps} total={data.dumpsTotal} />
		{:else}
			<SettingsTab database={d} bind:active />
		{/if}
	{/snippet}
</PageTabs>

<DatabaseDialogs bind:active />
