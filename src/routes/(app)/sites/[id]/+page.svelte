<script lang="ts">
	import ExternalLinkIcon from '@lucide/svelte/icons/external-link';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import { siteUrl } from '#lib/sites.js';
	import ArchiveDialog from '#lib/components/app/ArchiveDialog.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { act } from '#lib/action-url.js';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import ReleaseHistory from '#lib/components/app/ReleaseHistory.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import DeployTab from './DeployTab.svelte';
	import SettingsTab from './SettingsTab.svelte';
	import AccessTab from './AccessTab.svelte';
	import VisitsTab from './VisitsTab.svelte';
	import ShieldTab from './ShieldTab.svelte';
	import CacheCard from './CacheCard.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import SiteDnsCard from '#lib/components/dns/SiteDnsCard.svelte';
	import type { PageProps } from './$types';
	import PageTabs from '#lib/components/app/PageTabs.svelte';
	import { href } from '#lib/href.js';
	import { formatDateTime } from '#lib/format.js';

	let { data }: PageProps = $props();

	const tabLabels = {
		deploy: m.sites_tab_deploy,
		releases: m.sites_tab_releases,
		access: m.sites_tab_access,
		shield: m.sites_tab_shield,
		log: m.sites_tab_log,
		cache: m.sitecache_title,
		settings: m.sites_tab_settings
	};
	let jobId = $state<string | null>(null);
	let archiving = $state(false);
	// the site as a visitor opens it; none for a site that is off or has no domain
	const visitUrl = $derived(data.gate?.link ?? siteUrl(data.site));
</script>

{#snippet unreadable()}
	<Notice tone="err" title={m.siterules_unreadable_title()}>
		<p>{m.siterules_unreadable_desc()}</p>
	</Notice>
{/snippet}

<PageTitle section={`${data.site.name} · ${tabLabels[data.tab]()} · ${m.nav_sites()}`} />

<PageHeader title={data.site.name} back={href('/sites')}>
	{#snippet badges()}
		{#if !data.site.enabled}
			<StatusBadge tone="muted" text={m.sites_disabled()} />
		{:else if data.site.closed}
			<StatusBadge tone="err" text={m.sites_rules_closed()} />
		{:else if data.site.unguarded}
			<StatusBadge tone="err" text={m.sites_shield_closed()} />
		{/if}
	{/snippet}
	{#snippet meta()}
		{data.site.readable.join(', ')}
	{/snippet}
</PageHeader>

{#if data.gate}
	<Notice
		tone="warn"
		title={data.gate.link ? m.site_gate_title() : m.site_gate_over_title()}
		testid="site-gate"
	>
		<p>{data.gate.link ? m.site_gate_desc() : m.site_gate_over_desc()}</p>
		{#if data.gate.link && data.gate.until}
			<p>{m.site_gate_until({ time: formatDateTime(data.gate.until) })}</p>
		{/if}
		{#if data.gate.plain}<p>{m.site_gate_plain()}</p>{/if}
		{#if data.doors.length}
			<p>{m.site_gate_doors({ ports: data.doors.join(', ') })}</p>
		{/if}
		<div class="mt-2 flex flex-wrap gap-2">
			{#if data.gate.link}
				<Button
					variant="secondary"
					class="tap"
					href={data.gate.link}
					target="_blank"
					rel="noopener noreferrer"
				>
					<ExternalLinkIcon class="size-4" aria-hidden="true" />
					{m.store_open_site()}
				</Button>
			{/if}
			<ConfirmForm
				action={act('gateNew')}
				label={m.site_gate_new()}
				title={m.site_gate_new_title()}
				description={m.site_gate_new_desc()}
				confirmLabel={m.site_gate_new_confirm()}
				done={() => m.site_gate_renewed()}
			/>
			<ConfirmForm
				action={act('gateOff')}
				label={m.site_gate_open()}
				title={m.site_gate_open_title({ name: data.site.name })}
				description={m.site_gate_open_desc()}
				confirmLabel={m.site_gate_open_confirm()}
				done={() => m.site_gate_opened()}
			/>
		</div>
	</Notice>
{/if}

<!-- another record on the same route starts its parts over: nothing of the one before stays -->
{#key data.site.id}
	<PageTabs tabs={data.tabs} labels={tabLabels} value={data.tab}>
		{#snippet buttons()}
			{#if visitUrl}
				<HeaderIconButton
					icon={ExternalLinkIcon}
					href={visitUrl}
					external
					label={m.sites_visit({ name: data.site.name })}
					title={visitUrl}
					testid="site-visit"
				/>
			{/if}
		{/snippet}
		{#snippet children(t: keyof typeof tabLabels)}
			{#if t === 'deploy'}
				<DeployTab
					siteName={data.site.name}
					source={data.source}
					accounts={data.accounts}
					hook={data.hook}
					build={data.build}
					runtimes={data.runtimes}
					onjob={(id: string) => (jobId = id)}
					onarchive={() => (archiving = true)}
				/>
			{:else if t === 'releases'}
				<ReleaseHistory
					refreshScope="site"
					releases={data.releases}
					current={data.current}
					rollbackTitle={m.sites_rollback_title({ name: data.site.name })}
					rollbackDescription={(release: string) => m.sites_rollback_desc({ release })}
					onjob={(id: string) => (jobId = id)}
				/>
			{:else if t === 'access'}
				{#if data.rules}
					<AccessTab site={data.site} rules={data.rules} vpn={data.vpn} apps={data.appIds} />
				{:else}
					<SiteDnsCard refreshScope="site" siteId={data.site.id} domains={data.site.domains} />
				{/if}
			{:else if t === 'shield'}
				{#if data.rules?.unreadable}
					{@render unreadable()}
				{:else if data.rules && data.shield}
					<ShieldTab siteId={data.site.id} rules={data.rules} filter={data.shield} />
				{/if}
			{:else if t === 'cache'}
				{#if data.rules?.unreadable}
					{@render unreadable()}
				{:else if data.rules}
					<CacheCard
						cache={data.rules.cache}
						purge={data.rules.purge}
						domains={data.site.domains}
						dnsReady={data.dnsReady}
					/>
				{/if}
			{:else if t === 'log'}
				{#if data.visits}
					<VisitsTab
						siteId={data.site.id}
						visits={data.visits}
						on={data.rules?.log ?? true}
						query={data.rules?.logQuery ?? true}
					/>
				{/if}
			{:else}
				<SettingsTab
					site={data.site}
					apps={data.apps}
					targets={data.targets}
					dnsReady={data.dnsReady}
					onjob={(id: string) => (jobId = id)}
				/>
			{/if}
		{/snippet}
	</PageTabs>
{/key}

<ArchiveDialog
	bind:open={archiving}
	url={`/api/sites/${data.site.id}/archive`}
	description={m.sites_archive_desc()}
	onjob={(id: string) => (jobId = id)}
/>
<JobDialog bind:jobId title={m.sites_job_title({ name: data.site.name })} />
