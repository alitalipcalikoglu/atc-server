<script lang="ts">
	import { goto, replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import TabList from '#lib/components/app/TabList.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import type { ActiveDocker } from '#lib/docker.js';
	import * as m from '#lib/paraglide/messages.js';
	import ContainersTab from './ContainersTab.svelte';
	import DockerDialogs from './DockerDialogs.svelte';
	import ImagesTab from './ImagesTab.svelte';
	import NetworksTab from './NetworksTab.svelte';
	import StacksTab from './StacksTab.svelte';
	import InstallCard from './InstallCard.svelte';
	import SettingsTab from './SettingsTab.svelte';
	import VolumesTab from './VolumesTab.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const tabs = ['containers', 'images', 'volumes', 'networks', 'stacks', 'settings'] as const;
	const tabLabels = {
		containers: m.docker_tab_containers,
		images: m.docker_tab_images,
		volumes: m.docker_tab_volumes,
		networks: m.docker_tab_networks,
		stacks: m.docker_tab_stacks,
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

	// a job handed over by the container page (`?job=<id>&name=<container>`) is followed here
	let handedOver = false;
	$effect(() => {
		const job = page.url.searchParams.get('job');
		const name = page.url.searchParams.get('name');
		if (!job || handedOver) return;
		handedOver = true;
		startJob(job, m.docker_job_edit({ name: name ?? '' }));
		const rest = new SvelteURLSearchParams(page.url.searchParams.toString());
		rest.delete('job');
		rest.delete('name');
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- same-page query change
		void replaceState(`?${rest.toString()}`, {});
	});
</script>

<PageTitle section={ready ? `${tabLabels[data.tab]()} · ${m.nav_docker()}` : m.nav_docker()} />

<PageHeader title={m.nav_docker()}>
	{#snippet meta()}{m.docker_desc()}{/snippet}
	{#snippet actions()}
		{#if ready}<RefreshButton />{/if}
		{#if ready && data.tab === 'containers'}
			<Button class="tap" onclick={() => (active = { kind: 'create' })}>
				{m.docker_create()}
			</Button>
		{:else if ready && data.tab === 'images'}
			<Button class="tap" onclick={() => (active = { kind: 'pull' })}>{m.docker_pull()}</Button>
		{:else if ready && data.tab === 'volumes'}
			<Button class="tap" onclick={() => (active = { kind: 'createVolume' })}>
				{m.docker_volume_create()}
			</Button>
		{:else if ready && data.tab === 'networks'}
			<Button class="tap" onclick={() => (active = { kind: 'createNetwork' })}>
				{m.docker_network_create()}
			</Button>
		{:else if ready && data.tab === 'stacks'}
			<Button class="tap" onclick={() => (active = { kind: 'createStack' })}>
				{m.docker_stack_create()}
			</Button>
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
					{:else if t === 'networks'}
						<NetworksTab networks={data.networks} bind:active />
					{:else if t === 'stacks'}
						<StacksTab stacks={data.stacks} bind:active />
					{:else if data.status}
						<SettingsTab status={data.status} bind:active />
					{/if}
				{/if}
			</Tabs.Content>
		{/each}
	</Tabs.Root>
{/if}

<DockerDialogs
	bind:active
	impact={data.impact}
	networks={data.networks.map((n) => n.name)}
	onjob={startJob}
/>
<JobDialog bind:jobId title={jobTitle} />
