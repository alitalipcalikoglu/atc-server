<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import TabList from '#lib/components/app/TabList.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { isRunning, stateTone, type ActiveDocker } from '#lib/docker.js';
	import { stateLabel } from '#lib/docker-labels.js';
	import * as m from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import type { ResolvablePath } from '#lib/paths.js';
	import DockerDialogs from '../DockerDialogs.svelte';
	import LogsTab from './LogsTab.svelte';
	import OverviewTab from './OverviewTab.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const tabs = ['overview', 'logs'] as const;
	const tabLabels = { overview: m.docker_tab_overview, logs: m.docker_tab_logs };
	let active = $state<ActiveDocker>(null);
	const c = $derived(data.container);

	function selectTab(tab: string): void {
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- same-page query change
		void goto(`?${new SvelteURLSearchParams({ tab }).toString()}`, { reset: false });
	}
</script>

<PageTitle section={`${c.name} · ${tabLabels[data.tab]()} · ${m.nav_docker()}`} />

<PageHeader title={c.name} back={resolve(localizeHref('/docker') as ResolvablePath)}>
	{#snippet meta()}
		<span class="break-all">{c.image}</span>
		<span data-testid="container-state" data-state={c.state}>
			<StatusBadge tone={stateTone(c.state)} text={stateLabel(c.state)} />
		</span>
	{/snippet}
	{#snippet actions()}
		<Button
			variant="secondary"
			class="tap"
			onclick={() => (active = { kind: 'restart', container: c })}
		>
			{m.docker_restart()}
		</Button>
		{#if isRunning(c.state)}
			<Button
				variant="secondary"
				class="tap"
				onclick={() => (active = { kind: 'stop', container: c })}
			>
				{m.docker_stop()}
			</Button>
		{:else}
			<Button
				variant="secondary"
				class="tap"
				onclick={() => (active = { kind: 'start', container: c })}
			>
				{m.docker_start()}
			</Button>
		{/if}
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
				{#if t === 'overview'}
					<OverviewTab container={c} detail={data.detail} />
				{:else}
					<LogsTab id={c.id} logs={data.logs} />
				{/if}
			{/if}
		</Tabs.Content>
	{/each}
</Tabs.Root>

<DockerDialogs bind:active onjob={() => undefined} />
