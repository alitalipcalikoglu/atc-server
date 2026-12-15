<script lang="ts">
	import { goto } from '$app/navigation';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import TabList from '#lib/components/app/TabList.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import type { ActiveApp } from '#lib/apps.js';
	import * as m from '#lib/paraglide/messages.js';
	import AccountDialog from './AccountDialog.svelte';
	import AccountsTab from './AccountsTab.svelte';
	import AppDialogs from './AppDialogs.svelte';
	import AppsTab from './AppsTab.svelte';
	import RuntimesTab from './RuntimesTab.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const tabLabels = {
		apps: m.apps_tab_apps,
		accounts: m.apps_tab_accounts,
		runtimes: m.apps_tab_runtimes
	};
	let active = $state<ActiveApp>(null);
	let jobId = $state<string | null>(null);
	let addingAccount = $state(false);

	function selectTab(tab: string): void {
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- same-page query change
		void goto(`?${new SvelteURLSearchParams({ tab }).toString()}`, { reset: false });
	}
</script>

<PageTitle section={`${tabLabels[data.tab]()} · ${m.nav_apps()}`} />

<PageHeader title={m.nav_apps()}>
	{#snippet meta()}{m.apps_desc()}{/snippet}
	{#snippet actions()}
		{#if data.tab === 'apps'}
			<Button class="tap" onclick={() => (active = { kind: 'create' })}>{m.apps_new()}</Button>
		{:else if data.tab === 'accounts'}
			<Button class="tap" onclick={() => (addingAccount = true)}>{m.git_accounts_add()}</Button>
		{/if}
	{/snippet}
</PageHeader>

<Tabs.Root value={data.tab} onValueChange={selectTab}>
	<TabList>
		{#each ['apps', 'accounts', 'runtimes'] as const as t (t)}
			<Tabs.Trigger value={t} class="tap">{tabLabels[t]()}</Tabs.Trigger>
		{/each}
	</TabList>
	<Tabs.Content value="apps" class="flex flex-col gap-section">
		{#if data.tab === 'apps'}
			<AppsTab apps={data.apps} bind:active />
		{/if}
	</Tabs.Content>
	<Tabs.Content value="accounts" class="flex flex-col gap-section">
		{#if data.tab === 'accounts'}
			<AccountsTab accounts={data.accounts} />
		{/if}
	</Tabs.Content>
	<Tabs.Content value="runtimes" class="flex flex-col gap-section">
		{#if data.tab === 'runtimes'}
			<RuntimesTab runtimes={data.runtimes} onjob={(id: string) => (jobId = id)} />
		{/if}
	</Tabs.Content>
</Tabs.Root>

<AppDialogs
	bind:active
	runtimes={data.runtimes.map((r) => r.version)}
	accounts={data.accounts.filter((a) => a.status === 'ok')}
/>
<AccountDialog bind:open={addingAccount} />
<JobDialog bind:jobId title={m.apps_runtime_job_title()} />
