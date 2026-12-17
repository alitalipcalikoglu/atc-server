<script lang="ts">
	import GlobeIcon from '@lucide/svelte/icons/globe';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import RocketIcon from '@lucide/svelte/icons/rocket';
	import ShieldCheckIcon from '@lucide/svelte/icons/shield-check';
	import ShieldOffIcon from '@lucide/svelte/icons/shield-off';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import RowTitle from '#lib/components/app/RowTitle.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { formatDate } from '#lib/format.js';
	import { matchesQuery } from '#lib/filter.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { CaddyInfo } from '#lib/server/caddy/status.js';
	import {
		certTone,
		domainSummary,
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

	type Row = SiteView & { cert: CertState };

	let {
		sites,
		caddy,
		active = $bindable(null)
	}: { sites: readonly Row[]; caddy: CaddyInfo | null; active: ActiveSite } = $props();

	const kindLabels: Record<SiteKind, () => string> = {
		static: m.sites_kind_static,
		proxy: m.sites_kind_proxy,
		app: m.sites_kind_app
	};
	const certLabel = (c: CertState): string => {
		const labels: Record<CertKind, () => string> = {
			valid: () =>
				m.sites_cert_valid({ date: c.notAfter ? formatDate(c.notAfter.slice(0, 10)) : '' }),
			renewal_due: m.sites_cert_renewal_due,
			expired: m.sites_cert_expired,
			none: m.sites_cert_none,
			unknown: m.sites_cert_unknown
		};
		return labels[c.kind]();
	};

	let query = $state('');
	const visible = $derived(sites.filter((s) => matchesQuery(query, s.name, s.id, ...s.domains)));
</script>

{#snippet siteCell(s: Row)}
	{@const d = domainSummary(s.domains)}
	<RowTitle name={s.name} href={s.kind === 'static' ? href(`/sites/${s.id}`) : undefined}>
		<StatusBadge tone="info" text={kindLabels[s.kind]()} />
		<span data-testid="site-cert" data-kind={s.cert.kind}>
			<StatusBadge tone={certTone(s.cert.kind)} text={certLabel(s.cert)} />
		</span>
	</RowTitle>
	<div class="min-w-0 text-sm break-all text-muted-foreground">
		<span data-testid="site-domain">{d.first}</span>
		{#if d.more > 0}
			<span class="whitespace-nowrap" title={s.domains.slice(1).join(', ')}>
				{m.sites_domains_more({ count: d.more })}
			</span>
		{/if}
		{#if s.kind === 'proxy'}
			<span class="whitespace-nowrap">→ {s.upstream}</span>
		{:else if s.kind === 'app'}
			<span class="whitespace-nowrap">→ {s.appName}</span>
		{/if}
	</div>
{/snippet}

{#snippet enabledCell(s: Row)}
	<Switch
		bind:checked={() => s.enabled, () => (active = { kind: 'toggle', site: s })}
		aria-label={m.sites_enabled_switch({ name: s.name })}
	/>
{/snippet}

<SectionCard title={m.sites_list_title()} description={m.sites_list_desc()} layout="stack">
	{#snippet tools()}
		{#if sites.length > 0}
			<SearchField id="site-filter" label={m.sites_filter_label()} bind:value={query} />
		{/if}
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
				<span class="text-sm text-muted-foreground">
					{m.sites_caddy_version({ version: caddy.version })}
				</span>
			{/if}
		</div>
	{/if}
	{#if sites.length === 0}
		<EmptyState icon={GlobeIcon} title={m.sites_empty_title()} description={m.sites_empty_desc()} />
	{:else if visible.length === 0}
		<EmptyState title={m.filter_empty_title()} description={m.filter_empty_desc()} />
	{:else}
		<RecordTable
			label={m.sites_table_label()}
			testid="sites-table"
			items={visible}
			rowKey={(s: Row) => s.id}
			row={(s: Row) => ({ 'data-testid': 'site-row', 'data-id': s.id, 'data-name': s.name })}
			columns={[
				{ label: m.sites_col_site(), main: true, cell: siteCell },
				{ label: m.sites_col_enabled(), cell: enabledCell }
			]}
		>
			{#snippet actions(s: Row)}
				<RowMenu label={m.sites_row_menu({ name: s.name })}>
					<RowMenuItem
						icon={PencilIcon}
						label={m.sites_edit()}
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
							icon={ShieldCheckIcon}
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
			{/snippet}
		</RecordTable>
	{/if}
</SectionCard>
