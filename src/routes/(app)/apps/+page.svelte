<script lang="ts">
	import UnreadNotice from '#lib/components/app/UnreadNotice.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import DocsLink from '#lib/components/app/DocsLink.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import type { ActiveApp } from '#lib/apps.js';
	import { goto } from '$app/navigation';
	import { href } from '#lib/href.js';
	import * as m from '#lib/paraglide/messages.js';
	import AccountDialog from './AccountDialog.svelte';
	import AccountsTab from './AccountsTab.svelte';
	import AppDialogs from './AppDialogs.svelte';
	import AppsTab from './AppsTab.svelte';
	import RuntimesTab from './RuntimesTab.svelte';
	import type { PageProps } from './$types';
	import PageTabs from '#lib/components/app/PageTabs.svelte';

	let { data }: PageProps = $props();

	const tabLabels = {
		apps: m.apps_tab_apps,
		accounts: m.apps_tab_accounts,
		runtimes: m.apps_tab_runtimes
	};
	let active = $state<ActiveApp>(null);
	let jobId = $state<string | null>(null);
	/** The app whose installation the window shows; its page opens when the window is closed. */
	let installing = $state<string | null>(null);
	let installed = false;
	let addingAccount = $state(false);
</script>

<PageTitle section={`${tabLabels[data.tab]()} · ${m.nav_apps()}`} />

<PageHeader title={m.nav_apps()}>
	{#snippet meta()}
		{m.apps_desc()}
		<a href={href('/store')} class="underline underline-offset-4">{m.apps_store_link()}</a>
	{/snippet}
	{#snippet actions()}<DocsLink doc="apps" tab={data.tab} />{/snippet}
</PageHeader>

<UnreadNotice reason={data.unread} scope="apps" />

<PageTabs tabs={['apps', 'accounts', 'runtimes'] as const} labels={tabLabels} value={data.tab}>
	{#snippet children(t: keyof typeof tabLabels)}
		{#if t === 'apps'}
			<AppsTab apps={data.apps} bind:active />
		{:else if t === 'accounts'}
			<AccountsTab accounts={data.accounts} onadd={() => (addingAccount = true)} />
		{:else if t === 'runtimes'}
			<RuntimesTab runtimes={data.runtimes} php={data.php} onjob={(id: string) => (jobId = id)} />
		{/if}
	{/snippet}
</PageTabs>

<AppDialogs
	bind:active
	runtimes={data.runtimes.map((r) => r.version)}
	php={data.php}
	accounts={data.accounts.filter((a) => a.status === 'ok')}
	databases={data.databases}
	onjob={(id: string, app: string) => {
		installed = false;
		installing = app;
		jobId = id;
	}}
	quota={data.quota}
/>
<AccountDialog bind:open={addingAccount} />
<JobDialog
	bind:jobId={
		() => jobId,
		(id) => {
			jobId = id;
			const app = installing;
			installing = null;
			if (id === null && app && installed) void goto(href(`/apps/${app}?tab=overview`));
		}
	}
	title={installing ? m.apps_wp_job_title() : m.apps_runtime_job_title()}
	onend={(ok: boolean) => (installed = ok)}
/>
