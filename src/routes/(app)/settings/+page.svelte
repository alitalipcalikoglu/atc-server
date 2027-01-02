<script lang="ts">
	import DnsAccountsCard from '#lib/components/dns/DnsAccountsCard.svelte';
	import AuditTab from './AuditTab.svelte';
	import ApiTab from './ApiTab.svelte';
	import UsersTab from './UsersTab.svelte';
	import { page } from '$app/state';
	import { SETTINGS_TAB_IDS, settingsTab, type SettingsTab } from '#lib/settings-tabs.js';
	import FormError from '#lib/components/app/FormError.svelte';
	import DocsLink from '#lib/components/app/DocsLink.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import DependenciesTab from './DependenciesTab.svelte';
	import MaintenanceLimits from './MaintenanceLimits.svelte';
	import MaintenanceLogs from './MaintenanceLogs.svelte';
	import MaintenanceRecords from './MaintenanceRecords.svelte';
	import PanelUpdates from '#lib/components/update/PanelUpdates.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';
	import { Edited } from '#lib/edited.svelte.js';
	import PageTabs from '#lib/components/app/PageTabs.svelte';
	import AccountTab from './AccountTab.svelte';
	import GeneralTab from './GeneralTab.svelte';
	import SecurityTab from './SecurityTab.svelte';

	let { data, form }: PageProps = $props();

	// here, not in the tab: what was typed and not saved is still there after a look at another tab
	const sessionMax = new Edited(() => String(data.sessionMax));
	const lifetime = new Edited(() => String(data.sessionDays));

	const tab = $derived(settingsTab(page.url.searchParams.get('tab')));
	const tabLabels: Record<SettingsTab, () => string> = {
		general: m.settings_tab_general,
		account: m.settings_tab_account,
		security: m.settings_tab_security,
		users: m.settings_tab_users,
		api: m.settings_tab_api,
		maintenance: m.settings_tab_maintenance,
		dependencies: m.settings_tab_dependencies,
		updates: m.settings_tab_updates,
		dns: m.settings_tab_dns,
		audit: m.settings_tab_audit
	};

	const maintenanceForm = $derived(form?.kind === 'maintenance' ? form : undefined);
</script>

<PageTitle section="{m.nav_settings()} · {tabLabels[tab]()}" />

<PageHeader title={m.nav_settings()}>
	{#snippet meta()}{m.settings_desc()}{/snippet}
	{#snippet docs()}<DocsLink doc="settings" {tab} />{/snippet}
</PageHeader>

<PageTabs tabs={SETTINGS_TAB_IDS} labels={tabLabels} value={tab}>
	{#snippet children(t: keyof typeof tabLabels)}
		{#if t === 'general'}
			<GeneralTab {data} {form} />
		{:else if t === 'account'}
			<AccountTab {data} {form} />
		{:else if t === 'security'}
			<SecurityTab {data} {form} {sessionMax} {lifetime} />
		{:else if t === 'users'}
			{#if data.users}
				<UsersTab users={data.users} />
			{/if}
		{:else if t === 'maintenance'}
			{#if data.maintenance}
				{@const kept = data.maintenance}
				<MaintenanceLimits values={kept.values} times={kept.times} form={maintenanceForm} />
				<MaintenanceRecords status={kept.status} />
				<MaintenanceLogs
					values={kept.values}
					logs={kept.logs}
					restores={kept.restores}
					cacheBytes={kept.cacheBytes}
				/>
			{/if}
		{:else if t === 'dependencies'}
			{#if data.dependencies}
				<DependenciesTab data={data.dependencies} />
			{:else}
				<FormError message={m.deps_unavailable()} />
			{/if}
		{:else if t === 'audit'}
			{#if data.audit}
				<AuditTab audit={data.audit} />
			{/if}
		{:else if t === 'dns'}
			{#if data.dns}
				<DnsAccountsCard accounts={data.dns.accounts} />
			{/if}
		{:else if t === 'api'}
			{#if data.api}
				<ApiTab api={data.api} />
			{/if}
		{:else if t === 'updates'}
			{#if data.updates}
				<PanelUpdates data={data.updates} refreshScope="settings" />
			{/if}
		{/if}
	{/snippet}
</PageTabs>
