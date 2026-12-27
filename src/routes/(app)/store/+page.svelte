<script lang="ts">
	import DocsLink from '#lib/components/app/DocsLink.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import DockerSetup from '#lib/components/docker/DockerSetup.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTabs from '#lib/components/app/PageTabs.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { STORE_TABS, type StoreTab } from '#lib/store.js';
	import CatalogTab from './CatalogTab.svelte';
	import InstalledTab from './InstalledTab.svelte';
	import TemplatesTab from './TemplatesTab.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const labels: Record<StoreTab, () => string> = {
		catalog: m.store_tab_catalog,
		installed: m.store_tab_installed,
		templates: m.store_tab_templates
	};
</script>

<PageTitle section={m.nav_store()} />

<PageHeader title={m.nav_store()}>
	{#snippet meta()}{m.store_page_desc()}{/snippet}
	{#snippet actions()}<DocsLink doc="store" tab={data.tab} />{/snippet}
</PageHeader>

{#if data.tab === 'catalog' && !data.dockerReady && data.dockerInstalled !== null}
	<Notice title={m.db_no_docker_title()} testid="docker-missing">{m.store_no_docker_desc()}</Notice>
{/if}
<!-- the apps are Docker stacks: it is set up right here, with the Docker page's own part -->
<DockerSetup installed={data.dockerInstalled} ready={data.dockerReady} />

<PageTabs tabs={STORE_TABS} {labels} value={data.tab}>
	{#snippet children(t: StoreTab)}
		{#if t === 'catalog' && data.catalog}
			<CatalogTab
				catalog={data.catalog}
				stacks={data.stacks}
				dnsReady={data.dnsReady}
				noDocker={!data.dockerReady && data.dockerInstalled !== null}
			/>
		{:else if t === 'installed' && data.installs}
			<InstalledTab
				installs={data.installs}
				backupRepos={data.backupRepos}
				dnsReady={data.dnsReady}
			/>
		{:else if t === 'templates' && data.templates}
			<TemplatesTab templates={data.templates} />
		{/if}
	{/snippet}
</PageTabs>
