<script lang="ts">
	import { addressQuery } from '#lib/address-query.js';
	// Every certificate Caddy holds, with its dates and what uses it; a domain that still waits for
	// its first one is listed too. Used ones can be replaced, unused ones removed.
	import EraserIcon from '@lucide/svelte/icons/eraser';
	import CalendarSyncIcon from '@lucide/svelte/icons/calendar-sync';
	import Redo2Icon from '@lucide/svelte/icons/redo-2';
	import ShieldCheckIcon from '@lucide/svelte/icons/shield-check';
	import UploadIcon from '@lucide/svelte/icons/upload';
	import { toast } from '#lib/toast.js';
	import { act } from '#lib/action-url.js';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import RowTitle from '#lib/components/app/RowTitle.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import type { CertRow } from '#lib/certs.js';
	import { formatDate } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import { certTone, type ActiveSite, type SiteView } from '#lib/sites.js';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { RowActions } from '#lib/row-actions.svelte.js';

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
	let query = $state(addressQuery());
	const rows = $derived(certs ?? []);
	const unused = $derived(rows.filter((c) => !c.used && !c.uploaded));

	// the row stays set after its dialog closed: the confirm runs after the close
	let target = $state<CertRow | null>(null);
	let renewOpen = $state(false);
	/** A wildcard certificate the panel gets itself through the DNS provider. */
	const wild = (c: CertRow): boolean => c.domain.startsWith('*.');
	const targetWild = $derived(target !== null && wild(target));
	let removeOpen = $state(false);
	let uploadOpen = $state(false);
	let pem = $state({ cert: '', key: '' });
	let jobId = $state<string | null>(null);
	let jobDomain = $state('');

	const stateText = (c: CertRow): string => {
		if (c.daysLeft === null) return m.certs_state_waiting();
		if (c.state === 'expired') return m.certs_state_expired();
		return m.certs_state_days({ days: c.daysLeft });
	};
	const usedBy = (c: CertRow): string =>
		[
			...(c.panel ? [m.certs_used_panel()] : []),
			...(c.mail ? [m.nav_mail()] : []),
			...c.sites
		].join(', ');

	const verbs = new RowActions();
	const renew = async (c: CertRow): Promise<void> => {
		await verbs.run('renewCert', { domain: c.domain }, (data) => {
			if (typeof data.jobId !== 'string') return;
			jobDomain = c.domain;
			jobId = data.jobId;
		});
	};
	const remove = async (id: string): Promise<void> => {
		await verbs.run('removeCerts', { id }, (data) =>
			m.certs_removed({ count: Number(data.count) })
		);
	};
</script>

{#snippet certCell(c: CertRow)}
	<RowTitle name={c.domain}>
		<span data-testid="cert-state" data-kind={c.state}>
			<StatusBadge tone={certTone(c.state)} text={stateText(c)} />
		</span>
		{#if !c.used}
			<StatusBadge tone="muted" text={m.certs_unused()} />
		{/if}
		{#if c.uploaded}
			<StatusBadge tone="info" text={m.certs_uploaded()} />
		{/if}
	</RowTitle>
	<div class="text-sm break-words text-muted-foreground">
		{#if c.notBefore && c.notAfter}
			{#if c.issuer}{c.issuer} ·{/if}
			<span class="whitespace-nowrap">
				{m.certs_dates({ from: formatDate(c.notBefore), to: formatDate(c.notAfter) })}
			</span>
			{#if c.uploaded}
				{m.certs_uploaded_note()}
			{:else if c.used && c.renewsAt}
				{m.certs_renews({ date: formatDate(c.renewsAt) })}
			{/if}
		{:else if wild(c)}
			{m.certs_wildcard_desc()}
		{:else}
			{m.certs_waiting_desc()}
		{/if}
	</div>
	{#if c.problem}
		<div data-testid="cert-problem" class="text-sm break-words text-destructive">
			{m.certs_wildcard_failed({ error: c.problem })}
		</div>
	{/if}
{/snippet}

{#snippet usedCell(c: CertRow)}
	{c.used ? usedBy(c) : m.docker_value_none()}
{/snippet}

<SectionCard title={m.certs_title()} description={m.certs_desc()} layout="stack">
	{#snippet tools()}
		<SearchField count={rows.length} id="cert-filter" label={m.certs_filter()} bind:value={query} />
		<RefreshButton scope="sites" />
		{#if plain}
			<AddButton
				label={m.certs_request()}
				onclick={() => (active = { kind: 'https', site: null, on: true })}
			/>
		{/if}
		<HeaderIconButton
			label={m.certs_upload()}
			icon={UploadIcon}
			onclick={() => {
				pem = { cert: '', key: '' };
				uploadOpen = true;
			}}
		/>
		{#if unused.length > 0}
			<ConfirmButton
				label={m.certs_clean()}
				iconComponent={EraserIcon}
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
	{:else}
		<RecordTable
			label={m.certs_title()}
			items={rows}
			{query}
			match={(c: CertRow) => [c.domain, c.issuer, ...c.sites]}
			empty={{
				icon: ShieldCheckIcon,
				title: m.certs_empty_title(),
				description: m.certs_empty_desc()
			}}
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
						<RowMenuItem icon={Redo2Icon} label={m.certs_retry()} onselect={() => void renew(c)} />
					{:else if c.used && !c.uploaded}
						<RowMenuItem
							icon={CalendarSyncIcon}
							label={wild(c) ? m.certs_renew_now() : m.certs_renew()}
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
	label={targetWild ? m.certs_renew_now() : m.certs_renew()}
	bind:open={renewOpen}
	title={m.certs_renew_title()}
	description={targetWild
		? m.certs_renew_wildcard_desc({ domain: target?.domain ?? '' })
		: m.certs_renew_desc({ domain: target?.domain ?? '' })}
	confirmLabel={targetWild ? m.certs_renew_now_confirm() : m.certs_renew_confirm()}
	onconfirm={() => (target ? renew(target) : undefined)}
/>
<ConfirmButton
	trigger={false}
	label={m.certs_remove()}
	bind:open={removeOpen}
	title={m.certs_remove_title()}
	description={target?.uploaded
		? m.certs_remove_uploaded_desc({ domain: target.domain })
		: m.certs_remove_desc({ domain: target?.domain ?? '' })}
	confirmLabel={m.certs_remove_confirm()}
	onconfirm={() => (target?.id ? remove(target.id) : undefined)}
/>
<FormDialog
	bind:open={uploadOpen}
	title={m.certs_upload_title()}
	description={m.certs_upload_desc()}
	action={act('uploadCert')}
	submitLabel={m.certs_upload_submit()}
	onsuccess={(d: Record<string, unknown>) =>
		toast.success(m.certs_upload_done({ names: (d.names as string[]).join(', ') }))}
>
	{#snippet children(errors: Record<string, string>)}
		<TextareaField
			id="cert-pem"
			name="cert"
			label={m.certs_upload_cert()}
			help={m.certs_upload_cert_help()}
			error={errors.cert}
			rows={6}
			mono
			bind:value={pem.cert}
		/>
		<TextareaField
			id="cert-key"
			name="key"
			label={m.certs_upload_key()}
			help={m.certs_upload_key_help()}
			error={errors.key}
			rows={6}
			mono
			bind:value={pem.key}
		/>
	{/snippet}
</FormDialog>
<JobDialog bind:jobId title={m.jobkind_caddy_cert({ domain: jobDomain })} />
