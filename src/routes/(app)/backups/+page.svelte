<script lang="ts">
	import { goto } from '$app/navigation';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import { BACKUP_TABS, type ActiveBackup } from '#lib/backups.js';
	import { tabLabels } from '#lib/backup-labels.js';
	import * as m from '#lib/paraglide/messages.js';
	import BackupDialogs from './BackupDialogs.svelte';
	import OverviewTab from './OverviewTab.svelte';
	import PlanTab from './PlanTab.svelte';
	import RepositoryTab from './RepositoryTab.svelte';
	import SnapshotsTab from './SnapshotsTab.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let active = $state<ActiveBackup>(null);
	let jobId = $state<string | null>(null);
	let jobTitle = $state<string>(m.backup_job_run());

	function selectTab(tab: string): void {
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- same-page query change
		void goto(`?${new SvelteURLSearchParams({ tab }).toString()}`, { reset: false });
	}
	function startJob(id: string, title: string): void {
		jobTitle = title;
		jobId = id;
	}
	const ready = $derived(data.installed && data.repo !== null);
	const canConnect = $derived(data.tab === 'repository' && data.installed && data.repo === null);
</script>

<PageTitle section={`${tabLabels[data.tab]()} · ${m.nav_backups()}`} />

<PageHeader title={m.nav_backups()}>
	{#snippet meta()}{m.backup_desc()}{/snippet}
	{#snippet actions()}
		{#if data.tab === 'overview' && ready}
			<Button variant="secondary" class="tap" onclick={() => (active = { kind: 'check' })}>
				{m.backup_check()}
			</Button>
			<Button class="tap" onclick={() => (active = { kind: 'run' })}>{m.backup_run()}</Button>
		{:else if canConnect}
			<Button class="tap" onclick={() => (active = { kind: 'connect' })}>
				{m.backup_connect()}
			</Button>
		{/if}
	{/snippet}
</PageHeader>

<Tabs.Root value={data.tab} onValueChange={selectTab}>
	<Tabs.List class="max-w-full flex-wrap justify-start gap-1 group-data-horizontal/tabs:h-auto">
		{#each BACKUP_TABS as t (t)}
			<Tabs.Trigger value={t} class="tap h-9 flex-none">{tabLabels[t]()}</Tabs.Trigger>
		{/each}
	</Tabs.List>
	{#each BACKUP_TABS as t (t)}
		<Tabs.Content value={t} class="flex flex-col gap-section">
			{#if data.tab === t}
				{#if t === 'overview'}
					<OverviewTab {data} bind:active />
				{:else if t === 'snapshots'}
					<SnapshotsTab {data} tag={data.tag} bind:active />
				{:else if t === 'plan'}
					<PlanTab {data} />
				{:else}
					<RepositoryTab {data} bind:active />
				{/if}
			{/if}
		</Tabs.Content>
	{/each}
</Tabs.Root>

<BackupDialogs bind:active {data} onjob={startJob} />
<JobDialog bind:jobId title={jobTitle} />
