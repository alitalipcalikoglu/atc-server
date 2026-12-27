<script lang="ts">
	import FormError from '#lib/components/app/FormError.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import DocsLink from '#lib/components/app/DocsLink.svelte';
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
	import PageTabs from '#lib/components/app/PageTabs.svelte';

	let { data }: PageProps = $props();

	let active = $state<ActiveSecurity>(null);
	let keysUser = $state<string | null>(null);
	let jobId = $state<string | null>(null);
	let jobTitle = $state<string>(m.security_f2b_job_install());

	function startJob(id: string, title: string): void {
		jobTitle = title;
		jobId = id;
	}
</script>

<PageTitle section={`${tabLabels[data.tab]()} · ${m.nav_security()}`} />

<PageHeader title={m.nav_security()}>
	{#snippet meta()}{m.security_desc()}{/snippet}
	{#snippet actions()}<DocsLink doc="security" tab={data.tab} />{/snippet}
</PageHeader>

<PageTabs tabs={SECURITY_TABS} labels={tabLabels} value={data.tab}>
	{#snippet children(t: keyof typeof tabLabels)}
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
			<Fail2banTab fail2ban={data.fail2ban} clientIp={data.clientIp} bind:active />
		{:else}
			<FormError message={m.security_error_load()} />
		{/if}
	{/snippet}
</PageTabs>

<SecurityDialogs
	bind:active
	bind:keysUser
	users={data.users ?? []}
	jails={data.fail2ban?.jails ?? []}
	sshPorts={data.firewall?.sshPorts ?? data.ssh?.ports ?? []}
	firewallOn={data.firewall?.active ?? false}
	onjob={startJob}
/>
<JobDialog bind:jobId title={jobTitle} />
