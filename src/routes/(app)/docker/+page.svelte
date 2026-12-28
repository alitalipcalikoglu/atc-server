<script lang="ts">
	import { replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import DocsLink from '#lib/components/app/DocsLink.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import type { ActiveDocker } from '#lib/docker.js';
	import * as m from '#lib/paraglide/messages.js';
	import ContainersTab from './ContainersTab.svelte';
	import DockerDialogs from './DockerDialogs.svelte';
	import ImagesTab from './ImagesTab.svelte';
	import NetworksTab from './NetworksTab.svelte';
	import StacksTab from './StacksTab.svelte';
	import DockerSetup from '#lib/components/docker/DockerSetup.svelte';
	import SettingsTab from './SettingsTab.svelte';
	import VolumesTab from './VolumesTab.svelte';
	import type { PageProps } from './$types';
	import PageTabs from '#lib/components/app/PageTabs.svelte';
	import UnreadNotice from '#lib/components/app/UnreadNotice.svelte';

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
	let jobTitle = $state<string>('');

	// null: Docker was not heard from, which is neither "installed" nor "not installed"
	const installed = $derived(data.status ? data.status.installed : null);
	const ready = $derived(installed === true && data.status?.running === true);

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
		void replaceState(`?${rest.toString()}`, {});
	});
</script>

<PageTitle section={ready ? `${tabLabels[data.tab]()} · ${m.nav_docker()}` : m.nav_docker()} />

<PageHeader title={m.nav_docker()}>
	{#snippet meta()}{m.docker_desc()}{/snippet}
	{#snippet actions()}<DocsLink doc="docker" tab={data.tab} />{/snippet}
</PageHeader>

<UnreadNotice reason={data.unread} scope="docker" />
<DockerSetup {installed} {ready} />
{#if ready}
	<PageTabs {tabs} labels={tabLabels} value={data.tab}>
		{#snippet children(t: keyof typeof tabLabels)}
			{#if data.listUnread && t !== 'settings'}
				<!-- the notice above says why; an unread list is not drawn as an empty one -->
			{:else if t === 'containers'}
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
				<SettingsTab status={data.status} registries={data.registries} bind:active />
			{/if}
		{/snippet}
	</PageTabs>
{/if}

<DockerDialogs
	bind:active
	impact={data.impact}
	networks={data.tab === 'networks' ? data.networks.map((n) => n.name) : data.networkNames}
	dnsReady={data.dnsReady}
	accounts={data.accounts}
	onjob={startJob}
/>
<JobDialog bind:jobId title={jobTitle} />
