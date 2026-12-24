<script lang="ts">
	import type { RefreshScope } from '#lib/refresh.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	// Access tab of a site: what each of its domains points at at the DNS provider, compared with this
	// server's public address, and pointing a domain here. The provider is asked once the tab is
	// shown (one request), so a slow provider never holds the page.
	import { untrack } from 'svelte';
	import GlobeIcon from '@lucide/svelte/icons/globe';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Muted from '#lib/components/app/Muted.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RowTitle from '#lib/components/app/RowTitle.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import type { Tone } from '#lib/components/app/tone.js';
	import { Latest } from '#lib/latest.js';
	import { track } from '#lib/loading.svelte.js';
	import { href } from '#lib/href.js';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import type { DomainDns, DomainDnsState, SiteDns } from '#lib/server/dns/records.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		siteId,
		domains,
		refreshScope
	}: {
		siteId: string;
		domains: readonly string[];
		/** What its "Yenile" reloads: the page's scope; all page data when not given. */
		refreshScope?: RefreshScope;
	} = $props();

	let dns = $state<SiteDns | null>(null);
	const address = $derived(dns?.kind === 'ok' ? dns.address : '');
	/** The answer for the site and the domains as they are now, whichever comes last. */
	const asked = new Latest();
	async function load(id: string): Promise<void> {
		const got = await asked
			.run(async (signal): Promise<SiteDns> => {
				const res = await track(fetch(`/api/sites/${encodeURIComponent(id)}/dns`, { signal }));
				return res.ok
					? ((await res.json()) as SiteDns)
					: { kind: 'error', error: m.sitedns_error_status({ status: res.status }) };
			})
			// no answer at all (the connection): said in the card, not left as an unhandled error
			.catch((): { value: SiteDns } => ({
				value: { kind: 'error', error: m.sitedns_error_status({ status: 0 }) }
			}));
		if (got) dns = got.value;
	}
	// again whenever the site or its domains change (a save, a pointed record reloads the page data)
	$effect(() => {
		const id = siteId;
		void domains.join();
		untrack(() => void load(id));
	});

	const stateText: Record<DomainDnsState, () => string> = {
		ok: m.sitedns_state_ok,
		proxied: m.sitedns_state_proxied,
		other: m.sitedns_state_other,
		alias: m.sitedns_state_alias,
		missing: m.sitedns_state_missing,
		unmanaged: m.sitedns_state_unmanaged
	};
	const tone: Record<DomainDnsState, Tone> = {
		ok: 'ok',
		proxied: 'info',
		other: 'warn',
		alias: 'warn',
		missing: 'warn',
		unmanaged: 'info'
	};
	const verbs = new RowActions();
	const point = async (d: DomainDns, address: string): Promise<void> => {
		await verbs.run('dnsPoint', { domain: d.domain }, () =>
			m.sitedns_pointed({ domain: d.domain, address })
		);
		await load(siteId);
	};
</script>

{#snippet domainCell(d: DomainDns)}
	<RowTitle name={d.domain}>
		<span data-testid="site-dns-state" data-state={d.state}>
			<StatusBadge tone={tone[d.state]} text={stateText[d.state]()} />
		</span>
	</RowTitle>
	{#if d.values.length}
		<div class="min-w-0 font-mono text-sm break-all text-muted-foreground">
			{d.values.join(', ')}
		</div>
	{/if}
{/snippet}

<SectionCard title={m.sitedns_title()} description={m.sitedns_desc()} data-testid="site-dns">
	{#snippet tools()}
		<RefreshButton scope={refreshScope} />
	{/snippet}
	{#if dns === null}
		<!-- as tall as the answer: the address, then one row per domain -->
		<div
			class="flex flex-col gap-4"
			aria-busy="true"
			aria-label={m.sitedns_loading()}
			role="status"
		>
			<Skeleton class="h-5 w-64 max-w-full" />
			{#each domains as d (d)}<Skeleton class="h-16 w-full" />{/each}
		</div>
	{:else}
		{@const result = dns}
		{#if result.kind === 'none'}
			<Muted>
				{m.sitedns_none_before()}
				<a class="underline underline-offset-4" href={href('/settings?tab=dns')}>
					{m.sitedns_none_link()}
				</a>
				{m.sitedns_none_after()}
			</Muted>
		{:else if result.kind === 'error'}
			<Notice tone="err" title={m.sitedns_error_title()}>{result.error}</Notice>
		{:else}
			<Muted>{m.sitedns_address({ address: result.address })}</Muted>
			<RecordTable
				label={m.sitedns_title()}
				items={result.domains}
				empty={{ icon: GlobeIcon, title: m.sitedns_title(), description: m.sitedns_desc() }}
				rowKey={(d: DomainDns) => d.domain}
				row={(d: DomainDns) => ({ 'data-testid': 'site-dns-row', 'data-domain': d.domain })}
				columns={[{ label: m.sitedns_col_domain(), main: true, wrap: true, cell: domainCell }]}
			>
				{#snippet actions(d: DomainDns)}
					{#if d.state === 'missing' || d.state === 'other'}
						<ConfirmButton
							label={m.sitedns_point()}
							title={m.sitedns_point_title({ domain: d.domain })}
							description={d.state === 'other'
								? m.sitedns_point_desc_other({
										domain: d.domain,
										from: d.values.join(', '),
										address
									})
								: m.sitedns_point_desc_missing({ domain: d.domain, address })}
							confirmLabel={m.sitedns_point_submit()}
							tone="default"
							onconfirm={() => point(d, address)}
						/>
					{/if}
				{/snippet}
			</RecordTable>
		{/if}
	{/if}
</SectionCard>
