<script lang="ts">
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTabs from '#lib/components/app/PageTabs.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { STORE_TABS, type StoreTab } from '#lib/store.js';
	import CatalogTab from './CatalogTab.svelte';
	import CatalogsTab from './CatalogsTab.svelte';
	import InstalledTab from './InstalledTab.svelte';
	import TemplatesTab from './TemplatesTab.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const labels: Record<StoreTab, () => string> = {
		catalog: m.store_tab_catalog,
		installed: m.store_tab_installed,
		templates: m.store_tab_templates,
		catalogs: m.store_tab_catalogs
	};
</script>

<PageTitle section={m.nav_store()} />

<PageHeader title={m.nav_store()}>
	{#snippet meta()}{m.store_page_desc()}{/snippet}
</PageHeader>

<PageTabs tabs={STORE_TABS} {labels} value={data.tab}>
	{#snippet children(t: StoreTab)}
		{#if t === 'catalog' && data.catalog}
			<CatalogTab catalog={data.catalog} stacks={data.stacks} />
		{:else if t === 'installed' && data.installs}
			<InstalledTab installs={data.installs} backupRepos={data.backupRepos} />
		{:else if t === 'templates' && data.templates}
			<TemplatesTab templates={data.templates} />
		{:else if t === 'catalogs' && data.catalogs}
			<CatalogsTab catalogs={data.catalogs} />
		{/if}
	{/snippet}
</PageTabs>
