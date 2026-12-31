<script lang="ts">
	import { addressQuery } from '#lib/address-query.js';
	import RowIconButton from '#lib/components/app/RowIconButton.svelte';
	import ExternalLinkIcon from '@lucide/svelte/icons/external-link';
	import GlobeIcon from '@lucide/svelte/icons/globe';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import RocketIcon from '@lucide/svelte/icons/rocket';
	import ShieldCheckIcon from '@lucide/svelte/icons/shield-check';
	import FileBadgeIcon from '@lucide/svelte/icons/file-badge';
	import ShieldOffIcon from '@lucide/svelte/icons/shield-off';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import RowTitle from '#lib/components/app/RowTitle.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { formatDate } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { CaddyInfo } from '#lib/server/caddy/status.js';
	import {
		certTone,
		domainSummary,
		siteUrl,
		type CertKind,
		type ActiveSite,
		type CertState,
		type SiteKind,
		type SiteView
	} from '#lib/sites.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { href } from '#lib/href.js';
	import SwitchControl from '#lib/components/app/SwitchControl.svelte';
	import Muted from '#lib/components/app/Muted.svelte';

	type Row = SiteView & { cert: CertState; down: boolean };

	let {
		sites,
		caddy,
		active = $bindable(null)
	}: { sites: readonly Row[]; caddy: CaddyInfo | null; active: ActiveSite } = $props();

	const kindLabels: Record<SiteKind, () => string> = {
		static: m.sites_kind_static,
		proxy: m.sites_kind_proxy,
		app: m.sites_kind_app,
		container: m.sites_kind_container
	};
	const certLabel = (c: CertState): string => {
		const labels: Record<CertKind, () => string> = {
			valid: () => m.sites_cert_valid({ date: c.notAfter ? formatDate(c.notAfter) : '' }),
			renewal_due: m.sites_cert_renewal_due,
			expired: m.sites_cert_expired,
			none: m.sites_cert_none,
			unknown: m.sites_cert_unknown
		};
		return labels[c.kind]();
	};

	let query = $state(addressQuery());
</script>

{#snippet siteCell(s: Row)}
	{@const d = domainSummary(s.readable)}
	<RowTitle name={s.name} href={href(`/sites/${s.id}`)}>
		<StatusBadge tone="info" text={kindLabels[s.kind]()} />
		<span
			data-testid="site-cert"
			data-kind={s.cert.kind}
			title={s.cert.kind === 'valid' && s.cert.notAfter
				? m.setup_https_until({ date: formatDate(s.cert.notAfter) })
				: undefined}
		>
			<StatusBadge tone={certTone(s.cert.kind)} text={certLabel(s.cert)} />
		</span>
		{#if s.unreachable && s.enabled}
			<StatusBadge tone="err" text={m.sites_container_unreachable()} />
		{/if}
		{#if s.closed && s.enabled}
			<span data-testid="site-closed">
				<StatusBadge tone="err" text={m.sites_rules_closed()} />
			</span>
		{:else if s.unguarded && s.enabled}
			<StatusBadge tone="err" text={m.sites_shield_closed()} />
		{/if}
		{#if s.down && s.enabled}
			<span data-testid="site-down"><StatusBadge tone="err" text={m.uptime_state_down()} /></span>
		{/if}
	</RowTitle>
	<div class="min-w-0 text-sm wrap-anywhere whitespace-normal text-muted-foreground">
		<span data-testid="site-domain">{d.first}</span>
		{#if d.more > 0}
			<span class="whitespace-nowrap" title={s.readable.slice(1).join(', ')}>
				{m.sites_domains_more({ count: d.more })}
			</span>
		{/if}
		{#if s.kind === 'proxy'}
			<span>→ {s.upstream}</span>
		{:else if s.kind === 'app'}
			<span>→ {s.appName}</span>
		{:else if s.kind === 'container'}
			<span>→ {s.container}:{s.containerPort}</span>
		{/if}
	</div>
{/snippet}

{#snippet enabledCell(s: Row)}
	<SwitchControl
		checked={s.enabled}
		label={m.sites_enabled_switch({ name: s.name })}
		onchange={() => (active = { kind: 'toggle', site: s })}
	/>
{/snippet}

<SectionCard title={m.sites_list_title()} description={m.sites_list_desc()} layout="stack">
	{#snippet tools()}
		<SearchField
			count={sites.length}
			id="site-filter"
			label={m.sites_filter_label()}
			bind:value={query}
		/>
		<RefreshButton scope="sites" />
		<AddButton label={m.sites_new()} onclick={() => (active = { kind: 'create' })} />
	{/snippet}

	{#if caddy}
		<div class="flex min-w-0 flex-wrap items-center gap-2" data-testid="caddy-status">
			<span class="text-sm font-medium">{m.sites_caddy_label()}</span>
			{#if !caddy.reachable}
				<StatusBadge tone="err" text={m.sites_caddy_unreachable()} />
			{:else if caddy.running}
				<StatusBadge tone="ok" text={m.sites_caddy_running()} />
			{:else}
				<StatusBadge tone="err" text={m.sites_caddy_stopped()} />
			{/if}
			{#if caddy.version}
				<Muted as="span">
					{m.sites_caddy_version({ version: caddy.version })}
				</Muted>
			{/if}
		</div>
	{/if}
	<RecordTable
		label={m.sites_table_label()}
		testid="sites-table"
		items={sites}
		empty={{ icon: GlobeIcon, title: m.sites_empty_title(), description: m.sites_empty_desc() }}
		{query}
		match={(s: Row) => [s.name, s.id, s.container, ...s.domains]}
		rowKey={(s: Row) => s.id}
		row={(s: Row) => ({ 'data-testid': 'site-row', 'data-id': s.id, 'data-name': s.name })}
		columns={[
			{ label: m.sites_col_site(), main: true, cell: siteCell },
			{ label: m.sites_col_enabled(), cell: enabledCell }
		]}
	>
		{#snippet actions(s: Row)}
			{@const url = siteUrl(s)}
			<!-- stacked on phones: side by side they squeeze the name column under its badges -->
			<div class="flex items-center gap-1 max-sm:flex-col">
				{#if url}
					<RowIconButton
						icon={ExternalLinkIcon}
						href={url}
						external
						label={m.sites_visit({ name: s.name })}
						title={url}
					/>
				{/if}
				<RowMenu label={m.sites_row_menu({ name: s.name })}>
					<RowMenuItem
						icon={PencilIcon}
						label={m.action_edit()}
						onselect={() => (active = { kind: 'edit', site: s })}
					/>
					{#if s.kind === 'static'}
						<RowMenuItem
							icon={RocketIcon}
							label={m.sites_deploy()}
							href={href(`/sites/${s.id}?tab=deploy`)}
						/>
					{/if}
					{#if s.tls === 'auto'}
						<RowMenuItem
							icon={FileBadgeIcon}
							label={m.sites_certificates()}
							href={href(`/sites?tab=certificates&q=${encodeURIComponent(s.name)}`)}
						/>
						<RowMenuItem
							icon={ShieldOffIcon}
							label={m.sites_https_off()}
							onselect={() => (active = { kind: 'https', site: s, on: false })}
						/>
					{:else if s.enabled}
						<RowMenuItem
							icon={ShieldCheckIcon}
							label={m.sites_https_on()}
							onselect={() => (active = { kind: 'https', site: s, on: true })}
						/>
					{/if}
					<RowMenuItem
						icon={Trash2Icon}
						label={m.sites_delete()}
						danger
						onselect={() => (active = { kind: 'delete', site: s })}
					/>
				</RowMenu>
			</div>
		{/snippet}
	</RecordTable>
</SectionCard>
