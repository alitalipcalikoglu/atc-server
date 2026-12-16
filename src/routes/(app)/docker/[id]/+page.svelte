<script lang="ts">
	import { goto } from '$app/navigation';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { isRunning, stateTone, type ActiveDocker } from '#lib/docker.js';
	import { stateLabel } from '#lib/docker-labels.js';
	import * as m from '#lib/paraglide/messages.js';
	import DockerDialogs from '../DockerDialogs.svelte';
	import ConsoleTab from './ConsoleTab.svelte';
	import LogsTab from './LogsTab.svelte';
	import OverviewTab from './OverviewTab.svelte';
	import type { PageProps } from './$types';
	import PageTabs from '#lib/components/app/PageTabs.svelte';
	import { href } from '#lib/href.js';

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
		void goto(`${href('/docker')}?${q.toString()}`);
	}

	function selectTab(tab: string): void {
		const target = `?${new SvelteURLSearchParams({ tab }).toString()}`;
		// the console tab runs under the relaxed terminal Content-Security-Policy, so entering and
		// leaving it loads a fresh document instead of a client-side navigation
		if (tab === 'console' || data.tab === 'console') {
			window.location.assign(target);
			return;
		}
		void goto(target, { reset: false });
	}
</script>

<PageTitle section={`${c.name} · ${tabLabels[data.tab]()} · ${m.nav_docker()}`} />

<PageHeader title={c.name} back={href('/docker')} backReload={data.tab === 'console'}>
	{#snippet badges()}
		<span data-testid="container-state" data-state={c.state}>
			<StatusBadge tone={stateTone(c.state)} text={stateLabel(c.state)} />
		</span>
	{/snippet}
	{#snippet meta()}
		<span class="break-all">{c.image}</span>
	{/snippet}
</PageHeader>

<PageTabs {tabs} labels={tabLabels} value={data.tab} onselect={selectTab}>
	{#snippet children(t: keyof typeof tabLabels)}
		{#if t === 'overview'}
			<OverviewTab container={c} detail={data.detail} {editable} form={data.form} bind:active />
		{:else if t === 'logs'}
			<LogsTab id={c.id} name={c.name} logs={data.logs} />
		{:else}
			<ConsoleTab id={c.id} running={isRunning(c.state)} />
		{/if}
	{/snippet}
</PageTabs>

<DockerDialogs bind:active networks={data.networks} onjob={(id: string) => followOnList(id)} />
