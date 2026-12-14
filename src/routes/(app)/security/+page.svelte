<script lang="ts">
	import { goto } from '$app/navigation';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import FormError from '#lib/components/app/FormError.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import { SECURITY_TABS, type ActiveSecurity } from '#lib/security.js';
	import { tabLabels } from '#lib/security-labels.js';
	import * as m from '#lib/paraglide/messages.js';
	import Fail2banTab from './Fail2banTab.svelte';
	import FirewallTab from './FirewallTab.svelte';
	import OverviewTab from './OverviewTab.svelte';
	import SecurityDialogs from './SecurityDialogs.svelte';
	import SshTab from './SshTab.svelte';
	import UsersTab from './UsersTab.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let active = $state<ActiveSecurity>(null);
	let keysUser = $state<string | null>(null);
	let jobId = $state<string | null>(null);
	let jobTitle = $state<string>(m.security_f2b_job_install());

	function selectTab(tab: string): void {
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- same-page query change
		void goto(`?${new SvelteURLSearchParams({ tab }).toString()}`, { reset: false });
	}
	function startJob(id: string, title: string): void {
		jobTitle = title;
		jobId = id;
	}
	const canBan = $derived(data.tab === 'fail2ban' && (data.fail2ban?.jails.length ?? 0) > 0);
	const canAddRule = $derived(data.tab === 'firewall' && data.firewall?.installed === true);
</script>

<PageTitle section={`${tabLabels[data.tab]()} · ${m.nav_security()}`} />

<PageHeader title={m.nav_security()}>
	{#snippet meta()}{m.security_desc()}{/snippet}
	{#snippet actions()}
		{#if canAddRule}
			<Button class="tap" onclick={() => (active = { kind: 'addRule' })}>
				{m.security_rule_add()}
			</Button>
		{:else if canBan}
			<Button variant="outline" class="tap" onclick={() => (active = { kind: 'ban' })}>
				{m.security_ban()}
			</Button>
		{/if}
	{/snippet}
</PageHeader>

<Tabs.Root value={data.tab} onValueChange={selectTab}>
	<Tabs.List class="max-w-full flex-wrap justify-start gap-1 group-data-horizontal/tabs:h-auto">
		{#each SECURITY_TABS as t (t)}
			<Tabs.Trigger value={t} class="tap h-9 flex-none">{tabLabels[t]()}</Tabs.Trigger>
		{/each}
	</Tabs.List>
	{#each SECURITY_TABS as t (t)}
		<Tabs.Content value={t} class="flex flex-col gap-section">
			{#if data.tab === t}
				{#if t === 'overview'}
					{#if data.firewall && data.ssh && data.fail2ban}
						<OverviewTab
							findings={data.findings}
							firewall={data.firewall}
							ssh={data.ssh}
							fail2ban={data.fail2ban}
						/>
					{:else}
						<FormError message={m.security_error_load()} />
					{/if}
				{:else if t === 'firewall'}
					{#if data.firewall}
						<FirewallTab firewall={data.firewall} bind:active />
					{:else}
						<FormError message={m.security_error_load()} />
					{/if}
				{:else if t === 'ssh'}
					{#if data.ssh}
						<SshTab ssh={data.ssh} bind:active />
					{:else}
						<FormError message={m.security_error_load()} />
					{/if}
				{:else if t === 'users'}
					{#if data.users}
						<UsersTab users={data.users} bind:active bind:keysUser />
					{:else}
						<FormError message={m.security_error_load()} />
					{/if}
				{:else if data.fail2ban}
					<Fail2banTab fail2ban={data.fail2ban} bind:active />
				{:else}
					<FormError message={m.security_error_load()} />
				{/if}
			{/if}
		</Tabs.Content>
	{/each}
</Tabs.Root>

<SecurityDialogs
	bind:active
	bind:keysUser
	users={data.users ?? []}
	jails={data.fail2ban?.jails ?? []}
	sshPort={data.firewall?.sshPort ?? data.ssh?.port ?? 22}
	onjob={startJob}
/>
<JobDialog bind:jobId title={jobTitle} />
