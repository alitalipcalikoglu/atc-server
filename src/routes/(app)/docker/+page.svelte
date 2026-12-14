<script lang="ts">
	import { goto } from '$app/navigation';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import TabList from '#lib/components/app/TabList.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import type { ActiveDocker } from '#lib/docker.js';
	import * as m from '#lib/paraglide/messages.js';
	import ContainersTab from './ContainersTab.svelte';
	import DockerDialogs from './DockerDialogs.svelte';
	import ImagesTab from './ImagesTab.svelte';
	import InstallCard from './InstallCard.svelte';
	import SettingsTab from './SettingsTab.svelte';
	import VolumesTab from './VolumesTab.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const tabs = ['containers', 'images', 'volumes', 'settings'] as const;
	const tabLabels = {
		containers: m.docker_tab_containers,
		images: m.docker_tab_images,
		volumes: m.docker_tab_volumes,
		settings: m.docker_tab_settings
	};
	let active = $state<ActiveDocker>(null);
	let jobId = $state<string | null>(null);
	let jobTitle = $state<string>(m.docker_job_install());

	const installed = $derived(data.status?.installed === true);
	const ready = $derived(installed && data.status?.running === true);

	function selectTab(tab: string): void {
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- same-page query change
		void goto(`?${new SvelteURLSearchParams({ tab }).toString()}`, { reset: false });
	}
	function startJob(id: string, title: string): void {
		jobTitle = title;
		jobId = id;
	}
</script>

<PageTitle section={ready ? `${tabLabels[data.tab]()} · ${m.nav_docker()}` : m.nav_docker()} />

<PageHeader title={m.nav_docker()}>
	{#snippet meta()}{m.docker_desc()}{/snippet}
	{#snippet actions()}
		{#if ready && data.tab === 'images'}
			<Button class="tap" onclick={() => (active = { kind: 'pull' })}>{m.docker_pull()}</Button>
		{:else if ready && data.tab === 'settings'}
			<Button class="tap" onclick={() => (active = { kind: 'prune' })}>{m.docker_prune()}</Button>
		{/if}
	{/snippet}
</PageHeader>

{#if !installed}
	<InstallCard onopen={() => (active = { kind: 'install' })} />
{:else if !ready}
	<InstallCard stopped />
{:else}
	<Tabs.Root value={data.tab} onValueChange={selectTab}>
		<TabList>
			{#each tabs as t (t)}
				<Tabs.Trigger value={t} class="tap">{tabLabels[t]()}</Tabs.Trigger>
			{/each}
		</TabList>
		{#each tabs as t (t)}
			<Tabs.Content value={t} class="flex flex-col gap-section">
				{#if data.tab === t}
					{#if t === 'containers'}
						<ContainersTab containers={data.containers} bind:active />
					{:else if t === 'images'}
						<ImagesTab images={data.images} bind:active />
					{:else if t === 'volumes'}
						<VolumesTab volumes={data.volumes} bind:active />
					{:else if data.status}
						<SettingsTab status={data.status} bind:active />
					{/if}
				{/if}
			</Tabs.Content>
		{/each}
	</Tabs.Root>
{/if}

<DockerDialogs bind:active impact={data.impact} onjob={startJob} />
<JobDialog bind:jobId title={jobTitle} />
