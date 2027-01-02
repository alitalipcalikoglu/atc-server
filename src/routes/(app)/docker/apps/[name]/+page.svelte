<script lang="ts">
	import { replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import { onMount } from 'svelte';
	import DocsLink from '#lib/components/app/DocsLink.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTabs from '#lib/components/app/PageTabs.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import ReleaseHistory from '#lib/components/app/ReleaseHistory.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import UnreadNotice from '#lib/components/app/UnreadNotice.svelte';
	import { isRunning } from '#lib/docker.js';
	import EgressCard from '#lib/components/walls/EgressCard.svelte';
	import { act } from '#lib/action-url.js';
	import { href } from '#lib/href.js';
	import * as m from '#lib/paraglide/messages.js';
	import DeployTab from './DeployTab.svelte';
	import SettingsCard from './SettingsCard.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const tabLabels = {
		deploy: m.sites_tab_deploy,
		releases: m.sites_tab_releases,
		settings: m.sites_tab_settings
	};
	let jobId = $state<string | null>(null);
	const up = $derived(data.summary?.containers.some((c) => isRunning(c.state)) ?? false);

	// the window that made the app hands over the job of its first deploy
	onMount(() => {
		const job = page.url.searchParams.get('job');
		if (!job) return;
		jobId = job;
		void replaceState(page.url.pathname, {});
	});
</script>

<PageTitle section={`${data.name} · ${tabLabels[data.tab]()} · ${m.nav_docker()}`} />

<PageHeader title={data.name} back={href('/docker?tab=stacks')}>
	{#snippet badges()}
		{#if data.summary}
			<StatusBadge
				tone={up ? 'ok' : 'muted'}
				text={up ? m.docker_state_running() : m.images_state_off()}
			/>
		{/if}
	{/snippet}
	{#snippet meta()}{data.source?.repo ?? data.source?.url}{/snippet}
	{#snippet docs()}<DocsLink doc="docker" />{/snippet}
</PageHeader>

<UnreadNotice reason={data.unread} scope="docker" />

{#key data.name}
	<PageTabs tabs={data.tabs} labels={tabLabels} value={data.tab}>
		{#snippet children(t: keyof typeof tabLabels)}
			{#if t === 'deploy'}
				<DeployTab {data} onjob={(id: string) => (jobId = id)} />
			{:else if t === 'releases'}
				<ReleaseHistory
					refreshScope="docker"
					releases={data.releases}
					current={data.current}
					rollbackTitle={m.images_rollback_title({ name: data.name })}
					rollbackDescription={(release: string) => m.images_rollback_desc({ release })}
					onjob={(id: string) => (jobId = id)}
				/>
			{:else if data.settings}
				<SettingsCard settings={data.settings} networks={data.networks} />
				{#if data.egress}<EgressCard view={data.egress} action={act('egress')} />{/if}
			{/if}
		{/snippet}
	</PageTabs>
{/key}

<JobDialog bind:jobId title={m.images_job_title({ name: data.name })} />
