<script lang="ts">
	// Every certificate Caddy holds, with its dates and what uses it; a domain that still waits for
	// its first one is listed too. Used ones can be replaced, unused ones removed.
	import { toast } from 'svelte-sonner';
	import { page } from '$app/state';
	import BrushCleaningIcon from '@lucide/svelte/icons/brush-cleaning';
	import RotateCwIcon from '@lucide/svelte/icons/rotate-cw';
	import ShieldCheckIcon from '@lucide/svelte/icons/shield-check';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import RowTitle from '#lib/components/app/RowTitle.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { actionUrl } from '#lib/action-url.js';
	import type { CertRow } from '#lib/certs.js';
	import { matchesQuery } from '#lib/filter.js';
	import { formatDate } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import { postAction } from '#lib/post-action.js';
	import { certTone, type ActiveSite, type SiteView } from '#lib/sites.js';
	import SectionCard from '#lib/components/app/SectionCard.svelte';

	let {
		certs,
		sites,
		active = $bindable(null)
	}: {
		certs: readonly CertRow[] | null;
		sites: readonly SiteView[];
		active: ActiveSite;
	} = $props();
	const plain = $derived(sites.some((s) => s.enabled && s.tls === 'none'));

	// the row menu of a site opens the page with its name in the search box
	let query = $state(page.url.searchParams.get('q') ?? '');
	const rows = $derived(certs ?? []);
	const visible = $derived(rows.filter((c) => matchesQuery(query, c.domain, c.issuer, ...c.sites)));
	const unused = $derived(rows.filter((c) => !c.used));

	// the row stays set after its dialog closed: the confirm runs after the close
	let target = $state<CertRow | null>(null);
	let renewOpen = $state(false);
	let removeOpen = $state(false);
	let jobId = $state<string | null>(null);
	let jobDomain = $state('');

	const act = (name: string): string => actionUrl(page.url.search, name);
	const day = (iso: string): string => formatDate(iso.slice(0, 10));
	const stateText = (c: CertRow): string => {
		if (c.daysLeft === null) return m.certs_state_waiting();
		if (c.state === 'expired') return m.certs_state_expired();
		return m.certs_state_days({ days: c.daysLeft });
	};
	const usedBy = (c: CertRow): string =>
		[...(c.panel ? [m.certs_used_panel()] : []), ...c.sites].join(', ');

	async function renew(c: CertRow): Promise<void> {
		const res = await postAction(act('renewCert'), { domain: c.domain });
		if (res.ok && typeof res.data.jobId === 'string') {
			jobDomain = c.domain;
			jobId = res.data.jobId;
		} else if (!res.ok) toast.error(res.error);
	}

	async function remove(id: string): Promise<void> {
		const res = await postAction(act('removeCerts'), { id });
		if (res.ok) toast.success(m.certs_removed({ count: Number(res.data.count) }));
		else toast.error(res.error);
	}
</script>

{#snippet certCell(c: CertRow)}
	<RowTitle name={c.domain}>
		<span data-testid="cert-state" data-kind={c.state}>
			<StatusBadge tone={certTone(c.state)} text={stateText(c)} />
		</span>
		{#if !c.used}
			<StatusBadge tone="muted" text={m.certs_unused()} />
		{/if}
	</RowTitle>
	<div class="text-sm break-words text-muted-foreground">
		{#if c.notBefore && c.notAfter && c.renewsAt}
			{m.certs_dates({ issuer: c.issuer ?? '', from: day(c.notBefore), to: day(c.notAfter) })}
			{#if c.used}{m.certs_renews({ date: day(c.renewsAt) })}{/if}
		{:else}
			{m.certs_waiting_desc()}
		{/if}
	</div>
{/snippet}

{#snippet usedCell(c: CertRow)}
	{c.used ? usedBy(c) : m.docker_value_none()}
{/snippet}

<SectionCard title={m.certs_title()} description={m.certs_desc()} layout="stack">
	{#snippet tools()}
		{#if rows.length > 0}
			<SearchField id="cert-filter" label={m.certs_filter()} bind:value={query} />
		{/if}
		<RefreshButton scope="sites" />
		{#if plain}
			<AddButton
				label={m.certs_request()}
				onclick={() => (active = { kind: 'https', site: null, on: true })}
			/>
		{/if}
		{#if unused.length > 0}
			<ConfirmButton
				label={m.certs_clean()}
				iconComponent={BrushCleaningIcon}
				title={m.certs_clean_title()}
				description={m.certs_clean_desc({
					count: unused.length,
					names: unused.map((c) => c.domain).join(', ')
				})}
				confirmLabel={m.certs_clean_confirm()}
				onconfirm={() => remove('')}
			/>
		{/if}
	{/snippet}

	{#if certs === null}
		<EmptyState title={m.certs_error_title()} description={m.certs_error_desc()} />
	{:else if rows.length === 0}
		<EmptyState
			icon={ShieldCheckIcon}
			title={m.certs_empty_title()}
			description={m.certs_empty_desc()}
		/>
	{:else if visible.length === 0}
		<EmptyState title={m.filter_empty_title()} description={m.filter_empty_desc()} />
	{:else}
		<RecordTable
			label={m.certs_title()}
			items={visible}
			rowKey={(c: CertRow) => c.id ?? `waiting ${c.domain}`}
			row={(c: CertRow) => ({ 'data-testid': 'cert-row', 'data-domain': c.domain })}
			columns={[
				{ label: m.certs_col_domain(), main: true, wrap: true, cell: certCell },
				{ label: m.certs_col_used(), hideBelow: 'md', cell: usedCell }
			]}
		>
			{#snippet actions(c: CertRow)}
				<RowMenu label={m.sites_row_menu({ name: c.domain })}>
					{#if c.used && c.id === null}
						<RowMenuItem
							icon={RotateCwIcon}
							label={m.certs_retry()}
							onselect={() => void renew(c)}
						/>
					{:else if c.used}
						<RowMenuItem
							icon={RotateCwIcon}
							label={m.certs_renew()}
							onselect={() => {
								target = c;
								renewOpen = true;
							}}
						/>
					{:else}
						<RowMenuItem
							icon={Trash2Icon}
							label={m.certs_remove()}
							danger
							onselect={() => {
								target = c;
								removeOpen = true;
							}}
						/>
					{/if}
				</RowMenu>
			{/snippet}
		</RecordTable>
	{/if}
</SectionCard>

<ConfirmButton
	trigger={false}
	label={m.certs_renew()}
	bind:open={renewOpen}
	title={m.certs_renew_title()}
	description={m.certs_renew_desc({ domain: target?.domain ?? '' })}
	confirmLabel={m.certs_renew_confirm()}
	onconfirm={() => (target ? renew(target) : undefined)}
/>
<ConfirmButton
	trigger={false}
	label={m.certs_remove()}
	bind:open={removeOpen}
	title={m.certs_remove_title()}
	description={m.certs_remove_desc({ domain: target?.domain ?? '' })}
	confirmLabel={m.certs_remove_confirm()}
	onconfirm={() => (target?.id ? remove(target.id) : undefined)}
/>
<JobDialog bind:jobId title={m.jobkind_caddy_cert({ domain: jobDomain })} />
