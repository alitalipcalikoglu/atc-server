<script lang="ts">
	import UnreadNotice from '#lib/components/app/UnreadNotice.svelte';
	import { untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import { releaseLabel } from '#lib/sites.js';
	import ArchiveDialog from '#lib/components/app/ArchiveDialog.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import ReleaseHistory from '#lib/components/app/ReleaseHistory.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import Notice from '#lib/components/app/Notice.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { statusLabels } from '#lib/apps-labels.js';
	import { statusKey, statusTone, type ActiveApp } from '#lib/apps.js';
	import * as m from '#lib/paraglide/messages.js';
	import AppDialogs from '../AppDialogs.svelte';
	import DeployTab from './DeployTab.svelte';
	import EnvTab from './EnvTab.svelte';
	import FilesTab from './FilesTab.svelte';
	import LogsTab from './LogsTab.svelte';
	import OverviewTab from './OverviewTab.svelte';
	import ProcessButtons from './ProcessButtons.svelte';
	import SettingsTab from './SettingsTab.svelte';
	import type { PageProps } from './$types';
	import PageTabs from '#lib/components/app/PageTabs.svelte';
	import { href } from '#lib/href.js';
	import FilesDialog from '#lib/components/files/FilesDialog.svelte';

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

	/** The release files dialog is URL state: `?tab=releases&release=<name>` keeps it open. */
	function openRelease(release: { releaseDir: string | null }): void {
		const name = releaseLabel(release.releaseDir);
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

<PageHeader title={data.app.name} back={href('/apps')}>
	{#snippet badges()}
		<span data-testid="app-header-port">{m.apps_port({ port: data.app.port })}</span>
		<StatusBadge tone={statusTone(key)} text={statusLabels[key]()} />
	{/snippet}
</PageHeader>

<UnreadNotice reason={data.unread} scope="app" />

{#if data.recovery}
	<Notice
		tone={data.recovery.state === 'failed' ? 'err' : 'info'}
		title={data.recovery.state === 'failed'
			? m.apps_recovery_failed_title()
			: m.apps_recovery_title()}
		testid="deploy-recovery"
	>
		<p>
			{data.recovery.state === 'failed' ? m.apps_recovery_failed_desc() : m.apps_recovery_desc()}
		</p>
		{#if data.recovery.error}<p class="break-words">{data.recovery.error}</p>{/if}
		{#if data.recovery.state === 'failed' && data.tab !== 'deploy'}
			<Button variant="outline" class="tap mt-2" href={href(`/apps/${data.app.id}?tab=deploy`)}>
				{m.apps_recovery_deploy()}
			</Button>
		{/if}
	</Notice>
{/if}

<!-- another record on the same route starts its parts over: nothing of the one before stays -->
{#key data.app.id}
	<PageTabs {tabs} labels={tabLabels} value={data.tab}>
		{#snippet buttons()}
			<ProcessButtons app={data.app} deployed={data.app.currentRelease !== null} bind:active />
		{/snippet}
		{#snippet children(t: keyof typeof tabLabels)}
			{#if t === 'overview'}
				<OverviewTab
					app={data.app}
					processes={data.processes}
					currentRelease={data.app.currentRelease}
					sites={data.sites}
					writes={data.writes}
					health={data.health}
					disk={data.disk}
					memoryWarnPercent={data.memoryWarnPercent}
				/>
			{:else if t === 'deploy'}
				<DeployTab
					appName={data.app.name}
					appUser={data.app.user}
					source={data.source}
					accounts={data.accounts}
					hook={data.hook}
					recipe={data.recipe}
					startAfterDeploy={data.startAfterDeploy}
					backupBeforeDeploy={data.backupBeforeDeploy}
					zeroDowntime={data.zeroDowntime}
					healthChecked={data.healthChecked}
					dbSteps={data.dbSteps}
					startedWith={data.startedWith}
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
					refreshScope="app"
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
					appUser={data.app.user}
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
				<SettingsTab
					app={data.app}
					settings={data.settings}
					runtimes={data.runtimes}
					diskUsedBytes={data.disk?.usedBytes ?? null}
					quota={data.quota}
					vpn={data.vpn}
				/>
			{/if}
		{/snippet}
	</PageTabs>
{/key}

{#if data.releaseFiles && data.releaseOpen}
	<FilesDialog
		open
		title={m.apps_release_files_title({ release: data.releaseOpen })}
		path={data.releaseFiles.root}
		testid="release-files-dialog"
		onclose={() => void goto('?tab=releases', { reset: false })}
		data={data.releaseFiles}
		base={releaseBase}
		actionPrefix="fs_"
		scope="app"
	/>
{/if}

<ArchiveDialog
	bind:open={archiving}
	url={`/api/apps/${data.app.id}/archive`}
	description={m.apps_archive_desc()}
	onjob={(id: string) => (jobId = id)}
/>
<JobDialog bind:jobId title={jobTitle} />
<AppDialogs bind:active runtimes={data.runtimes} accounts={[]} />
