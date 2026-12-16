<script lang="ts">
	import { untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import FileManager from '#lib/components/files/FileManager.svelte';
	import { releaseLabel } from '#lib/sites.js';
	import TabList from '#lib/components/app/TabList.svelte';
	import ArchiveDialog from '#lib/components/app/ArchiveDialog.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import ReleaseHistory from '#lib/components/app/ReleaseHistory.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { statusLabels } from '#lib/apps-labels.js';
	import { statusKey, statusTone, type ActiveApp } from '#lib/apps.js';
	import * as m from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import type { ResolvablePath } from '#lib/paths.js';
	import AppDialogs from '../AppDialogs.svelte';
	import DeployTab from './DeployTab.svelte';
	import EnvTab from './EnvTab.svelte';
	import FilesTab from './FilesTab.svelte';
	import LogsTab from './LogsTab.svelte';
	import OverviewTab from './OverviewTab.svelte';
	import SettingsTab from './SettingsTab.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const tabs = ['overview', 'deploy', 'releases', 'logs', 'env', 'files', 'settings'] as const;
	const tabLabels = {
		overview: m.apps_tab_overview,
		deploy: m.apps_tab_deploy,
		releases: m.apps_tab_releases,
		logs: m.apps_tab_logs,
		env: m.apps_tab_env,
		files: m.apps_tab_files,
		settings: m.apps_tab_settings
	};
	let jobId = $state<string | null>(null);
	let jobTitle = $state<string>(untrack(() => m.apps_job_title({ name: data.app.name })));
	let archiving = $state(false);
	let active = $state<ActiveApp>(null);

	const key = $derived(statusKey(data.app.process));

	function selectTab(tab: string): void {
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- same-page query change
		void goto(`?${new SvelteURLSearchParams({ tab }).toString()}`, { reset: false });
	}
	/** The release files dialog is URL state: `?tab=releases&release=<name>` keeps it open. */
	function openRelease(release: { releaseDir: string | null }): void {
		const name = releaseLabel(release.releaseDir);
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- same-page query change
		void goto(`?${new SvelteURLSearchParams({ tab: 'releases', release: name }).toString()}`, {
			reset: false
		});
	}
	const releaseBase = $derived(
		data.releaseOpen
			? `/apps/${data.app.id}?${new SvelteURLSearchParams({ tab: 'releases', release: data.releaseOpen }).toString()}`
			: ''
	);
</script>

<PageTitle section={`${data.app.name} · ${tabLabels[data.tab]()} · ${m.nav_apps()}`} />

<PageHeader title={data.app.name} back={resolve(localizeHref('/apps') as ResolvablePath)}>
	{#snippet badges()}
		<span data-testid="app-header-port">{m.apps_port({ port: data.app.port })}</span>
		<StatusBadge tone={statusTone(key)} text={statusLabels[key]()} />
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
					<OverviewTab
						app={data.app}
						processes={data.processes}
						currentRelease={data.app.currentRelease}
						sites={data.sites}
						bind:active
					/>
				{:else if t === 'deploy'}
					<DeployTab
						appName={data.app.name}
						appUser={data.app.user}
						source={data.source}
						recipe={data.recipe}
						scripts={data.scripts}
						lastCommit={data.lastCommit}
						onjob={(id: string, title?: string) => {
							jobTitle = title ?? m.apps_job_title({ name: data.app.name });
							jobId = id;
						}}
						onarchive={() => (archiving = true)}
					/>
				{:else if t === 'releases'}
					<ReleaseHistory
						releases={data.releases}
						current={data.app.currentRelease}
						rollbackTitle={m.apps_rollback_title({ name: data.app.name })}
						rollbackDescription={(release: string) => m.apps_rollback_desc({ release })}
						onjob={(id: string) => (jobId = id)}
						cleanup={data.cleanup}
						onfiles={openRelease}
					/>
				{:else if t === 'logs'}
					<LogsTab appId={data.app.id} appName={data.app.name} logs={data.logs} />
				{:else if t === 'files' && data.files}
					<FilesTab
						appId={data.app.id}
						files={data.files}
						configFiles={data.configFiles}
						hasRelease={data.app.currentRelease !== null}
					/>
				{:else if t === 'env'}
					<EnvTab
						text={data.envText}
						nodeEnv={data.app.nodeEnv}
						canRestart={data.app.process !== null && data.app.process !== undefined}
						onrestart={() => (active = { kind: 'restart', app: data.app })}
					/>
				{:else if data.settings}
					<SettingsTab app={data.app} settings={data.settings} runtimes={data.runtimes} />
				{/if}
			{/if}
		</Tabs.Content>
	{/each}
</Tabs.Root>

{#if data.releaseFiles && data.releaseOpen}
	<Dialog.Root
		open
		onOpenChange={(v) => {
			if (!v) selectTab('releases');
		}}
	>
		<Dialog.Content
			size="lg"
			class="max-h-[calc(100dvh-2rem)] overflow-y-auto"
			data-testid="release-files-dialog"
		>
			<Dialog.Header>
				<Dialog.Title>{m.apps_release_files_title({ release: data.releaseOpen })}</Dialog.Title>
				<Dialog.Description class="font-mono text-xs break-all">
					{data.releaseFiles.root}
				</Dialog.Description>
			</Dialog.Header>
			<FileManager data={data.releaseFiles} base={releaseBase} actionPrefix="fs_" scope="app" />
		</Dialog.Content>
	</Dialog.Root>
{/if}

<ArchiveDialog
	bind:open={archiving}
	url={`/api/apps/${data.app.id}/archive`}
	description={m.apps_archive_desc()}
	onjob={(id: string) => (jobId = id)}
/>
<JobDialog bind:jobId title={jobTitle} />
<AppDialogs bind:active runtimes={data.runtimes} accounts={[]} />
