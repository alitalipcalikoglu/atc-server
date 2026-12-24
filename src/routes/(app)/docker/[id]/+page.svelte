<script lang="ts">
	import { goto } from '$app/navigation';
	import { Latest } from '#lib/latest.js';
	import { track } from '#lib/loading.svelte.js';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import UnreadNotice from '#lib/components/app/UnreadNotice.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { isRunning, stateTone, type ActiveDocker } from '#lib/docker.js';
	import { stateLabel } from '#lib/docker-labels.js';
	import * as m from '#lib/paraglide/messages.js';
	import DockerDialogs from '../DockerDialogs.svelte';
	import ConsoleTab from './ConsoleTab.svelte';
	import ContainerLogs from '#lib/components/docker/ContainerLogs.svelte';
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
	const editable = $derived(c.own);

	// arriving from the list menu's "Düzenle…" opens the dialog straight away (once)
	let editOpened = false;
	$effect(() => {
		if (data.editOpen && editable && !editOpened) {
			editOpened = true;
			active = { kind: 'edit', container: c, form: data.form };
		}
	});

	// The networks the edit window offers: asked for when it opens. Until they are there it shows
	// the container's own, so nothing it has is missing from the list.
	let networks = $state.raw<readonly string[] | null>(null);
	const networksAsked = new Latest();
	$effect(() => {
		if (active?.kind !== 'edit' || data.networks || networks) return;
		void networksAsked
			.run(async (signal) => {
				const res = await track(fetch('/api/docker/networks', { signal }));
				return res.ok ? ((await res.json()) as { networks: string[] }).networks : null;
			})
			.then(
				(got) => {
					if (got?.value) networks = got.value;
				},
				() => undefined
			);
	});

	// Recreating gives the container a new id, so this page's address stops resolving while the
	// job runs: the list page follows the job instead.
	function followOnList(jobId: string): void {
		const q = new SvelteURLSearchParams({ job: jobId, name: c.name });
		void goto(`${href('/docker')}?${q.toString()}`);
	}
</script>

<PageTitle section={`${c.name} · ${tabLabels[data.tab]()} · ${m.nav_docker()}`} />

<PageHeader title={c.name} back={href('/docker')}>
	{#snippet badges()}
		<span data-testid="container-state" data-state={c.state}>
			<StatusBadge tone={stateTone(c.state)} text={stateLabel(c.state)} />
		</span>
		{#if c.imageUpdate}
			<StatusBadge tone="info" text={m.docker_image_update()} />
		{/if}
	{/snippet}
	{#snippet meta()}
		<span class="break-all">{c.image}</span>
	{/snippet}
</PageHeader>

<UnreadNotice reason={data.unread} scope="container" />

<!-- another record on the same route starts its parts over: nothing of the one before stays -->
{#key c.id}
	<PageTabs {tabs} labels={tabLabels} value={data.tab}>
		{#snippet children(t: keyof typeof tabLabels)}
			{#if t === 'overview'}
				<OverviewTab container={c} detail={data.detail} {editable} form={data.form} bind:active />
			{:else if t === 'logs'}
				<ContainerLogs id={c.id} name={c.name} logs={data.logs} />
			{:else}
				<ConsoleTab id={c.id} running={isRunning(c.state)} />
			{/if}
		{/snippet}
	</PageTabs>
{/key}

<DockerDialogs
	bind:active
	networks={data.networks ?? networks ?? data.form.networks}
	dnsReady={data.dnsReady}
	onjob={(id: string) => followOnList(id)}
/>
