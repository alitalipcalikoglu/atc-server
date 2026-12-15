<script lang="ts">
	import { resolve } from '$app/paths';
	import type { ResolvablePath } from '#lib/paths.js';
	import { goto } from '$app/navigation';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import TabList from '#lib/components/app/TabList.svelte';
	import ArchiveDialog from '#lib/components/app/ArchiveDialog.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import ReleaseHistory from '#lib/components/app/ReleaseHistory.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import DeployTab from './DeployTab.svelte';
	import SettingsTab from './SettingsTab.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const tabs = ['deploy', 'releases', 'settings'] as const;
	const tabLabels = {
		deploy: m.sites_tab_deploy,
		releases: m.sites_tab_releases,
		settings: m.sites_tab_settings
	};
	let jobId = $state<string | null>(null);
	let archiving = $state(false);

	function selectTab(tab: string): void {
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- same-page query change
		void goto(`?${new SvelteURLSearchParams({ tab }).toString()}`, { reset: false });
	}
</script>

<PageTitle section={`${data.site.name} · ${tabLabels[data.tab]()} · ${m.nav_sites()}`} />

<PageHeader title={data.site.name} back={resolve(localizeHref('/sites') as ResolvablePath)}>
	{#snippet badges()}
		{#if !data.site.enabled}
			<StatusBadge tone="muted" text={m.sites_disabled()} />
		{/if}
	{/snippet}
	{#snippet meta()}
		{data.site.domains.join(', ')}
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
				{#if t === 'deploy'}
					<DeployTab
						siteName={data.site.name}
						source={data.source}
						onjob={(id: string) => (jobId = id)}
						onarchive={() => (archiving = true)}
					/>
				{:else if t === 'releases'}
					<ReleaseHistory
						releases={data.releases}
						current={data.current}
						rollbackTitle={m.sites_rollback_title({ name: data.site.name })}
						rollbackDescription={(release: string) => m.sites_rollback_desc({ release })}
						onjob={(id: string) => (jobId = id)}
					/>
				{:else}
					<SettingsTab site={data.site} apps={data.apps} />
				{/if}
			{/if}
		</Tabs.Content>
	{/each}
</Tabs.Root>

<ArchiveDialog
	bind:open={archiving}
	url={`/api/sites/${data.site.id}/archive`}
	description={m.sites_archive_desc()}
	onjob={(id: string) => (jobId = id)}
/>
<JobDialog bind:jobId title={m.sites_job_title({ name: data.site.name })} />
