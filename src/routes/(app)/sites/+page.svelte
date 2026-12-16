<script lang="ts">
	import { goto } from '$app/navigation';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import TabList from '#lib/components/app/TabList.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import type { ActiveSite } from '#lib/sites.js';
	import CertificatesTab from './CertificatesTab.svelte';
	import PanelTab from './PanelTab.svelte';
	import SiteDialogs from './SiteDialogs.svelte';
	import SitesTab from './SitesTab.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const tabLabels = {
		sites: m.sites_tab_sites,
		certificates: m.sites_tab_certificates,
		panel: m.sites_tab_panel
	};
	let active = $state<ActiveSite>(null);

	function selectTab(tab: string): void {
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- same-page query change
		void goto(`?${new SvelteURLSearchParams({ tab }).toString()}`, { reset: false });
	}
</script>

<PageTitle section={`${tabLabels[data.tab]()} · ${m.nav_sites()}`} />

<PageHeader title={m.nav_sites()}>
	{#snippet meta()}{m.sites_desc()}{/snippet}
</PageHeader>

<Tabs.Root value={data.tab} onValueChange={selectTab}>
	<TabList>
		{#each ['sites', 'certificates', 'panel'] as const as t (t)}
			<Tabs.Trigger value={t} class="tap">{tabLabels[t]()}</Tabs.Trigger>
		{/each}
	</TabList>
	<Tabs.Content value="sites" class="flex flex-col gap-section">
		{#if data.tab === 'sites'}
			<SitesTab sites={data.sites} caddy={data.caddy} bind:active />
		{/if}
	</Tabs.Content>
	<Tabs.Content value="certificates" class="flex flex-col gap-section">
		{#if data.tab === 'certificates'}
			<CertificatesTab certs={data.certs} />
		{/if}
	</Tabs.Content>
	<Tabs.Content value="panel" class="flex flex-col gap-section">
		{#if data.tab === 'panel'}
			<PanelTab panel={data.panel} />
		{/if}
	</Tabs.Content>
</Tabs.Root>

<SiteDialogs bind:active apps={data.apps} />
