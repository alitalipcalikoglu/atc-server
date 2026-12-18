<script lang="ts">
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import type { ActiveSite } from '#lib/sites.js';
	import CertificatesTab from './CertificatesTab.svelte';
	import MonitorTab from './MonitorTab.svelte';
	import PanelTab from './PanelTab.svelte';
	import SiteDialogs from './SiteDialogs.svelte';
	import SitesTab from './SitesTab.svelte';
	import type { PageProps } from './$types';
	import PageTabs from '#lib/components/app/PageTabs.svelte';

	let { data }: PageProps = $props();

	const tabLabels = {
		sites: m.sites_tab_sites,
		monitor: m.sites_tab_monitor,
		certificates: m.sites_tab_certificates,
		panel: m.sites_tab_panel
	};
	let active = $state<ActiveSite>(null);
</script>

<PageTitle section={`${tabLabels[data.tab]()} · ${m.nav_sites()}`} />

<PageHeader title={m.nav_sites()}>
	{#snippet meta()}{m.sites_desc()}{/snippet}
</PageHeader>

<PageTabs
	tabs={['sites', 'monitor', 'certificates', 'panel'] as const}
	labels={tabLabels}
	value={data.tab}
>
	{#snippet children(t: keyof typeof tabLabels)}
		{#if t === 'sites'}
			<SitesTab sites={data.sites} caddy={data.caddy} bind:active />
		{:else if t === 'monitor'}
			<MonitorTab checks={data.uptime} />
		{:else if t === 'certificates'}
			<CertificatesTab certs={data.certs} sites={data.sites} bind:active />
		{:else if t === 'panel'}
			<PanelTab panel={data.panel} />
		{/if}
	{/snippet}
</PageTabs>

<SiteDialogs bind:active apps={data.apps} targets={data.targets} sites={data.sites} />
