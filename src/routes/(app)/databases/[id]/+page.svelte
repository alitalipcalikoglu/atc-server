<script lang="ts">
	import Notice from '#lib/components/app/Notice.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { dbStateTone, type ActiveDatabase, engineTitle } from '#lib/databases.js';
	import { dbStateLabel } from '#lib/databases-labels.js';
	import * as m from '#lib/paraglide/messages.js';
	import DatabaseDialogs from '../DatabaseDialogs.svelte';
	import DataTab from './data/DataTab.svelte';
	import DumpsTab from './DumpsTab.svelte';
	import RewindCard from './RewindCard.svelte';
	import OverviewTab from './OverviewTab.svelte';
	import SettingsTab from './SettingsTab.svelte';
	import type { PageProps } from './$types';
	import PageTabs from '#lib/components/app/PageTabs.svelte';
	import { href } from '#lib/href.js';
	import UnreadNotice from '#lib/components/app/UnreadNotice.svelte';
	import { dbStateKey } from '#lib/databases.js';

	let { data }: PageProps = $props();

	const tabs = ['overview', 'data', 'dumps', 'settings'] as const;
	const tabLabels = {
		overview: m.db_tab_overview,
		data: m.db_tab_data,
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
		<span
			data-testid="database-state"
			data-state={dbStateKey(d.state) === 'running' || dbStateKey(d.state) === 'stopped'
				? d.state
				: dbStateKey(d.state)}
		>
			<StatusBadge tone={dbStateTone(d.state)} text={dbStateLabel(d.state)} />
		</span>
		{#if d.imageUpdate}
			<StatusBadge tone="info" text={m.docker_image_update()} />
		{/if}
	{/snippet}
</PageHeader>

<UnreadNotice reason={data.unread} scope="database" />
{#if data.passwordShown}
	<Notice tone="warn" title={m.db_password_shown_title()} testid="password-shown">
		{m.db_password_shown_body()}
	</Notice>
{/if}
<!-- another record on the same route starts its parts over: nothing of the one before stays -->
{#key d.id}
	<PageTabs {tabs} labels={tabLabels} value={data.tab}>
		{#snippet children(t: keyof typeof tabLabels)}
			{#if t === 'overview'}
				<OverviewTab
					database={d}
					overview={data.overview}
					connection={data.connection}
					bind:active
				/>
			{:else if t === 'data'}
				{#if data.data}<DataTab database={d} data={data.data} />{/if}
			{:else if t === 'dumps'}
				{#if data.rewind}<RewindCard database={d} rewind={data.rewind} />{/if}
				<DumpsTab database={d} dumps={data.dumps} total={data.dumpsTotal} />
			{:else}
				<SettingsTab database={d} memorySuggestMb={data.memorySuggestMb} bind:active />
			{/if}
		{/snippet}
	</PageTabs>
{/key}

<DatabaseDialogs bind:active />
