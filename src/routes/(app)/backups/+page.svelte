<script lang="ts">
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
	import PageTabs from '#lib/components/app/PageTabs.svelte';

	let { data }: PageProps = $props();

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
</PageHeader>

<PageTabs tabs={BACKUP_TABS} labels={tabLabels} value={data.tab}>
	{#snippet children(t: keyof typeof tabLabels)}
		{#if t === 'overview'}
			<OverviewTab {data} bind:active />
		{:else if t === 'snapshots'}
			<SnapshotsTab {data} tag={data.tag} bind:active />
		{:else if t === 'plan'}
			<PlanTab {data} />
		{:else}
			<RepositoryTab {data} bind:active />
		{/if}
	{/snippet}
</PageTabs>

<BackupDialogs bind:active {data} onjob={startJob} />
<JobDialog bind:jobId title={jobTitle} />
