<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import TabList from '#lib/components/app/TabList.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { isRunning, stateTone, type ActiveDocker } from '#lib/docker.js';
	import { stateLabel } from '#lib/docker-labels.js';
	import * as m from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import type { ResolvablePath } from '#lib/paths.js';
	import DockerDialogs from '../DockerDialogs.svelte';
	import ConsoleTab from './ConsoleTab.svelte';
	import LogsTab from './LogsTab.svelte';
	import OverviewTab from './OverviewTab.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const tabs = ['overview', 'logs', 'console'] as const;
	const tabLabels = {
		overview: m.docker_tab_overview,
		logs: m.docker_tab_logs,
		console: m.docker_tab_console
	};
	let active = $state<ActiveDocker>(null);
	const c = $derived(data.container);
	const editable = $derived(!c.managed && !c.stack);

	// arriving from the list menu's "Düzenle…" opens the dialog straight away (once)
	let editOpened = false;
	$effect(() => {
		if (data.editOpen && editable && !editOpened) {
			editOpened = true;
			active = { kind: 'edit', container: c, form: data.form };
		}
	});

	// Recreating gives the container a new id, so this page's address stops resolving while the
	// job runs: the list page follows the job instead.
	function followOnList(jobId: string): void {
		const q = new SvelteURLSearchParams({ job: jobId, name: c.name });
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved path plus query
		void goto(`${resolve(localizeHref('/docker') as ResolvablePath)}?${q.toString()}`);
	}

	function selectTab(tab: string): void {
		const target = `?${new SvelteURLSearchParams({ tab }).toString()}`;
		// the console tab runs under the relaxed terminal Content-Security-Policy, so entering and
		// leaving it loads a fresh document instead of a client-side navigation
		if (tab === 'console' || data.tab === 'console') {
			window.location.assign(target);
			return;
		}
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- same-page query change
		void goto(target, { reset: false });
	}
</script>

<PageTitle section={`${c.name} · ${tabLabels[data.tab]()} · ${m.nav_docker()}`} />

<PageHeader
	title={c.name}
	back={resolve(localizeHref('/docker') as ResolvablePath)}
	backReload={data.tab === 'console'}
>
	{#snippet badges()}
		<span data-testid="container-state" data-state={c.state}>
			<StatusBadge tone={stateTone(c.state)} text={stateLabel(c.state)} />
		</span>
	{/snippet}
	{#snippet meta()}
		<span class="break-all">{c.image}</span>
	{/snippet}
	{#snippet actions()}
		<RefreshButton iconOnly />
		{#if editable}
			<Button
				variant="secondary"
				class="tap"
				onclick={() => (active = { kind: 'edit', container: c, form: data.form })}
			>
				{m.docker_edit()}
			</Button>
		{/if}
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
				{:else if t === 'logs'}
					<LogsTab id={c.id} name={c.name} logs={data.logs} />
				{:else}
					<ConsoleTab id={c.id} running={isRunning(c.state)} />
				{/if}
			{/if}
		</Tabs.Content>
	{/each}
</Tabs.Root>

<DockerDialogs bind:active networks={data.networks} onjob={(id: string) => followOnList(id)} />
