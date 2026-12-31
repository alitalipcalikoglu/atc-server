<script lang="ts">
	import { invalidate } from '$app/navigation';
	import { laterVisible } from '#lib/visible.js';
	import { REFRESH } from '#lib/refresh.js';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import DocsLink from '#lib/components/app/DocsLink.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import { BACKUP_TABS, pendingRetryMs, type ActiveBackup } from '#lib/backups.js';
	import { tabLabels } from '#lib/backup-labels.js';
	import * as m from '#lib/paraglide/messages.js';
	import BackupDialogs from './BackupDialogs.svelte';
	import CoverageTab from './CoverageTab.svelte';
	import DepotTab from './DepotTab.svelte';
	import OverviewTab from './OverviewTab.svelte';
	import PlanTab from './PlanTab.svelte';
	import RepositoryTab from './RepositoryTab.svelte';
	import SnapshotsTab from './SnapshotsTab.svelte';
	import type { PageProps } from './$types';
	import PageTabs from '#lib/components/app/PageTabs.svelte';
	import UnreadNotice from '#lib/components/app/UnreadNotice.svelte';

	let { data }: PageProps = $props();

	// a slow repository does not hold up the page: what is still being read is asked for again
	// (not from a tab nobody looks at, and less often the longer it takes)
	let asked = 0;
	$effect(() => {
		if (!data.pending) {
			asked = 0;
			return;
		}
		return laterVisible(() => void invalidate(REFRESH.backups), pendingRetryMs(asked++));
	});

	let active = $state<ActiveBackup>(null);
	let jobId = $state<string | null>(null);
	let jobTitle = $state<string>(m.backup_job_run());

	function startJob(id: string, title: string): void {
		jobTitle = title;
		jobId = id;
	}
</script>

<PageTitle section={`${tabLabels[data.tab]()} · ${m.nav_backups()}`} />

<PageHeader title={m.nav_backups()}>
	{#snippet meta()}{m.backup_desc()}{/snippet}
	{#snippet docs()}<DocsLink doc="backups" tab={data.tab} />{/snippet}
</PageHeader>

<UnreadNotice reason={data.unread} scope="backups" />

<PageTabs tabs={BACKUP_TABS} labels={tabLabels} value={data.tab}>
	{#snippet children(t: keyof typeof tabLabels)}
		{#if t === 'overview'}
			<OverviewTab {data} bind:active />
		{:else if t === 'snapshots'}
			<SnapshotsTab {data} tag={data.tag} bind:active />
		{:else if t === 'coverage'}
			<CoverageTab {data} />
		{:else if t === 'plan'}
			<PlanTab {data} />
		{:else if t === 'service'}
			{#if data.depot}<DepotTab depot={data.depot} />{/if}
		{:else}
			<RepositoryTab {data} bind:active />
		{/if}
	{/snippet}
</PageTabs>

<BackupDialogs bind:active {data} onjob={startJob} />
<JobDialog bind:jobId title={jobTitle} />
