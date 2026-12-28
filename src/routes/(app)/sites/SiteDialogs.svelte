<script lang="ts">
	import { siteDeleteDesc } from '#lib/sites-labels.js';
	import { untrack } from 'svelte';
	import { toast } from '#lib/toast.js';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import {
		emptySiteValues,
		valuesOf,
		type ActiveSite,
		type SiteValues,
		type SiteView
	} from '#lib/sites.js';
	import SiteCreateDialog from '#lib/components/app/SiteCreateDialog.svelte';
	import SiteFields from '#lib/components/app/SiteFields.svelte';
	import type { SiteTarget } from '#lib/docker.js';
	import { showDnsDropResult, showSiteWarning } from '#lib/site-warning.js';
	import { dialogsOf } from '#lib/dialogs.js';
	import { act } from '#lib/action-url.js';
	import SiteDeleteDns from '#lib/components/dns/SiteDeleteDns.svelte';

	let {
		active = $bindable(null),
		apps,
		targets,
		sites,
		dnsReady = false
	}: {
		active: ActiveSite;
		apps: readonly { id: string; name: string }[];
		targets: readonly SiteTarget[];
		sites: readonly SiteView[];
		dnsReady?: boolean;
	} = $props();

	// HTTPS: the sites that can get it, the chosen one and the job that follows its certificate
	const plain = $derived(sites.filter((s) => s.enabled && s.tls === 'none'));
	let chosen = $state('');
	let dropDns = $state(false);
	let job = $state<string | null>(null);
	let jobDomain = $state('');

	let values = $state<SiteValues>(emptySiteValues());

	// every opening starts from the site's current values
	$effect(() => {
		const a = active;
		if (!a) return;
		untrack(() => {
			if (a.kind === 'https') chosen = a.site?.id ?? plain[0]?.id ?? '';
			else if (a.kind !== 'create') values = valuesOf(a.site);
		});
	});

	const dialogs = dialogsOf(
		() => active,
		() => (active = null)
	);

	const site = $derived(active && active.kind !== 'create' ? active.site : null);
	const target = $derived(active?.kind === 'https' ? sites.find((s) => s.id === chosen) : null);
	const domains = $derived((target ?? site)?.domains.join(', ') ?? '');
	const enabling = $derived(site ? !site.enabled : false);
</script>

{#if active?.kind === 'create'}
	<SiteCreateDialog bind:open={dialogs.create.open} {apps} {targets} {dnsReady} />
{:else if active?.kind === 'edit' && site}
	<FormDialog
		bind:open={dialogs.edit.open}
		title={m.sites_edit_title({ name: site.name })}
		description={m.sites_edit_desc()}
		action={act('update')}
		fields={{ id: site.id, seen: site.revision }}
		submitLabel={m.action_save()}
		onsuccess={(d: Record<string, unknown>) => {
			toast.success(m.sites_edit_done({ name: values.name }));
			showSiteWarning(d.warning);
		}}
	>
		{#snippet children(errors: Record<string, string>)}
			<SiteFields
				bind:values
				{apps}
				{targets}
				{errors}
				idPrefix="sites-edit"
				savedKind={site.kind}
			/>
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'toggle' && site}
	<FormDialog
		bind:open={dialogs.toggle.open}
		danger
		title={enabling
			? m.sites_enable_title({ name: site.name })
			: m.sites_disable_title({ name: site.name })}
		description={enabling ? m.sites_enable_desc({ domains }) : m.sites_disable_desc({ domains })}
		action={act('toggle')}
		fields={{ id: site.id, enabled: enabling ? '1' : '0' }}
		submitLabel={enabling ? m.sites_enable_submit() : m.sites_disable_submit()}
		onsuccess={() =>
			toast.success(
				enabling
					? m.sites_enable_done({ name: site.name })
					: m.sites_disable_done({ name: site.name })
			)}
	/>
{:else if active?.kind === 'https'}
	{@const a = active}
	<FormDialog
		bind:open={dialogs.https.open}
		danger={!a.on}
		title={a.on ? m.sites_https_on_title() : m.sites_https_off_title()}
		description={a.on ? m.sites_https_on_desc({ domains }) : m.sites_https_off_desc({ domains })}
		action={act('https')}
		fields={{ value: a.on ? '1' : '0', ...(a.site && { id: a.site.id }) }}
		submitLabel={a.on ? m.sites_https_on_submit() : m.sites_https_off_submit()}
		onsuccess={(d: Record<string, unknown>) => {
			if (typeof d.jobId !== 'string') return void toast.success(m.sites_https_off_done());
			jobDomain = target?.domains[0] ?? '';
			job = d.jobId;
		}}
	>
		{#if !a.site}
			<SelectField
				id="https-site"
				name="id"
				label={m.sites_col_site()}
				options={plain.map((s) => ({ value: s.id, label: s.name }))}
				bind:value={chosen}
			/>
		{/if}
	</FormDialog>
{:else if active?.kind === 'delete' && site}
	<FormDialog
		bind:open={dialogs.delete.open}
		danger
		title={m.sites_delete_title({ name: site.name })}
		description={siteDeleteDesc(site)}
		action={act('delete')}
		fields={{ id: site.id, dns: dropDns ? '1' : '0' }}
		submitLabel={m.sites_delete_submit()}
		onsuccess={(d: Record<string, unknown>) => {
			toast.success(m.sites_delete_done({ name: site.name }));
			showDnsDropResult(d.dnsDrop);
		}}
	>
		{#if dnsReady}<SiteDeleteDns id="sites-delete-dns" bind:checked={dropDns} />{/if}
	</FormDialog>
{/if}

<JobDialog bind:jobId={job} title={m.jobkind_caddy_cert({ domain: jobDomain })} />
