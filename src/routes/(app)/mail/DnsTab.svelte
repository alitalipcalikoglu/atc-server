<script lang="ts">
	// Mail › DNS: the records a domain needs so that its mail arrives and is believed, what is there
	// now, and writing them at the DNS provider of the panel.
	import GlobeIcon from '@lucide/svelte/icons/globe';
	import { goto } from '$app/navigation';
	import CopyButton from '#lib/components/app/CopyButton.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import type { Tone } from '#lib/components/app/tone.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { act } from '#lib/action-url.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import type { Replies } from '#lib/api-replies.js';
	import { getJson } from '#lib/get-json.js';
	import { href } from '#lib/href.js';
	import { Latest } from '#lib/latest.js';
	import type {
		MailDnsChange,
		MailDnsView,
		MailRecordId,
		MailRecordState,
		MailRecordView,
		MailView
	} from '#lib/mail.js';
	import * as m from '#lib/paraglide/messages.js';
	import { toastSaved } from '#lib/saved-toast.js';

	let {
		mail,
		domain,
		provider
	}: {
		mail: MailView;
		domain: string | null;
		provider: boolean;
	} = $props();
	/** The last answer; it stays while the next one for the same domain is on its way. */
	let last = $state.raw<MailDnsView | null>(null);
	const dns = $derived(last?.domain === domain ? last : null);
	let failed = $state<string | null>(null);
	const latest = new Latest();
	async function load(domain: string): Promise<void> {
		const query = new URLSearchParams({ domain }).toString();
		const got = await latest
			.run((signal) => getJson<Replies['mail/dns']>(`/api/mail/dns?${query}`, { signal }))
			.catch(() => ({ value: { error: m.form_send_failed() } }));
		if (!got) return;
		failed = 'error' in got.value ? got.value.error : null;
		if ('view' in got.value) last = got.value.view;
	}
	// name servers that do not answer never hold the page; asked again with every reload of it
	$effect(() => {
		void mail;
		if (domain) void load(domain);
		return () => latest.cancel();
	});
	let writing = $state(false);

	const names: Record<MailRecordId, { title: () => string; why: () => string }> = {
		address: { title: m.mail_dns_address, why: m.mail_dns_address_why },
		mx: { title: m.mail_dns_mx, why: m.mail_dns_mx_why },
		spf: { title: m.mail_dns_spf, why: m.mail_dns_spf_why },
		dkim: { title: m.mail_dns_dkim, why: m.mail_dns_dkim_why },
		dmarc: { title: m.mail_dns_dmarc, why: m.mail_dns_dmarc_why },
		mtaStsHost: { title: m.mail_dns_mta_sts_host, why: m.mail_dns_mta_sts_host_why },
		mtaSts: { title: m.mail_dns_mta_sts, why: m.mail_dns_mta_sts_why },
		tlsRpt: { title: m.mail_dns_tls_rpt, why: m.mail_dns_tls_rpt_why },
		autoconfig: { title: m.mail_dns_autoconfig, why: m.mail_dns_autoconfig_why }
	};
	const states: Record<MailRecordState, { tone: Tone; text: () => string }> = {
		ok: { tone: 'ok', text: m.mail_dns_state_ok },
		missing: { tone: 'err', text: m.mail_dns_state_missing },
		different: { tone: 'warn', text: m.mail_dns_state_different },
		alias: { tone: 'info', text: m.mail_dns_state_alias },
		unknown: { tone: 'muted', text: m.mail_dns_state_unknown }
	};
	const actions: Record<MailDnsChange['action'], { tone: Tone; text: () => string }> = {
		create: { tone: 'ok', text: m.mail_dns_create },
		update: { tone: 'warn', text: m.mail_dns_update },
		remove: { tone: 'err', text: m.mail_dns_remove }
	};
	const right = $derived(dns?.records.filter((r) => r.state === 'ok').length ?? 0);
</script>

{#snippet recordCell(r: MailRecordView)}
	<div class="flex min-w-0 flex-wrap items-center gap-2">
		<span class="font-medium">{names[r.id].title()}</span>
		<StatusBadge tone={states[r.state].tone} text={states[r.state].text()} />
	</div>
	<Muted as="span">{names[r.id].why()}</Muted>
	<div class="font-mono text-sm break-all">
		<span class="text-muted-foreground">{r.type}</span>
		{r.name}
	</div>
	<div class="line-clamp-3 font-mono text-sm break-all">{r.value}</div>
	{#if r.found.length}
		<div class="text-sm break-all text-muted-foreground">
			{m.mail_dns_now({ value: r.found.join(' | ') })}
		</div>
	{/if}
{/snippet}

{#snippet recordsOf(dns: MailDnsView)}
	<div class="flex flex-wrap items-center justify-between gap-3">
		<Muted data-testid="mail-dns-count">
			{m.mail_dns_count({ right, all: dns.records.length, domain: dns.domain })}
		</Muted>
		{#if dns.changes.length}
			<Button class="tap" onclick={() => (writing = true)}>{m.mail_dns_write()}</Button>
		{/if}
	</div>
	<RecordTable
		label={m.mail_dns_title()}
		testid="mail-dns-records"
		items={dns.records}
		rowKey={(r: MailRecordView) => r.id}
		row={(r: MailRecordView) => ({ 'data-record': r.id, 'data-state': r.state })}
		columns={[{ label: m.mail_dns_record(), main: true, wrap: true, cell: recordCell }]}
	>
		{#snippet actions(r: MailRecordView)}
			<CopyButton value={r.value} label={m.mail_dns_copy({ name: names[r.id].title() })} />
		{/snippet}
	</RecordTable>
{/snippet}

{#if !domain}
	<EmptyState
		icon={GlobeIcon}
		title={m.mail_domains_empty_title()}
		description={m.mail_domains_empty_desc()}
	/>
{:else}
	<SectionCard
		title={m.mail_dns_title()}
		description={m.mail_dns_desc()}
		layout="stack"
		data-testid="mail-dns"
	>
		{#snippet tools()}<RefreshButton scope="mail" />{/snippet}
		{#if mail.domains.length > 1}
			<SelectField
				id="mail-dns-domain"
				label={m.mail_domain()}
				options={mail.domains.map((d) => ({ value: d.domain, label: d.domain }))}
				bind:value={
					() => domain,
					(next) =>
						void goto(`?${new URLSearchParams({ tab: 'dns', domain: next }).toString()}`, {
							reset: false
						})
				}
			/>
		{/if}
		{#if failed ?? dns?.error}
			<Notice tone="err" title={m.mail_dns_error_title()}>{failed ?? dns?.error}</Notice>
		{:else if !provider}
			<Notice tone="info" title={m.mail_dns_no_provider_title()} testid="mail-dns-manual">
				{m.mail_dns_no_provider()}
				<a class="underline" href={href('/settings?tab=dns')}>{m.mail_dns_connect()}</a>
			</Notice>
		{:else if dns?.byHand}
			<Notice tone="info" title={m.mail_dns_by_hand_title()}>
				{m.mail_dns_by_hand({ count: dns.byHand })}
			</Notice>
		{/if}
		{#if dns}
			{@render recordsOf(dns)}
		{:else if !failed}
			<!-- as tall as the answer: one row per record -->
			<div
				class="flex flex-col gap-4"
				role="status"
				aria-busy="true"
				aria-label={m.mail_dns_loading()}
			>
				<Skeleton class="h-9 w-64 max-w-full" />
				{#each Object.keys(names) as id (id)}<Skeleton class="h-28 w-full" />{/each}
			</div>
		{/if}
	</SectionCard>

	{#if writing && dns}
		<FormDialog
			bind:open={writing}
			title={m.mail_dns_write_title()}
			description={m.mail_dns_write_desc({ domain: dns.domain })}
			action={act('dnsWrite')}
			fields={{ domain: dns.domain, stamp: dns.stamp }}
			submitLabel={m.mail_dns_write_submit()}
			size="md"
			onsuccess={(d: Record<string, unknown>) => toastSaved(d, m.mail_dns_written())}
		>
			<ul
				class="flex max-h-[50vh] flex-col divide-y overflow-y-auto"
				data-testid="mail-dns-changes"
			>
				{#each dns.changes as c, i (i)}
					<li class="flex min-w-0 flex-col gap-1 py-2.5">
						<div class="flex min-w-0 flex-wrap items-center gap-2">
							<StatusBadge tone={actions[c.action].tone} text={actions[c.action].text()} />
							<span class="font-mono text-sm break-all">{c.type} {c.name}</span>
						</div>
						{#if c.from !== null}
							<span class="line-clamp-2 text-sm break-all text-muted-foreground">
								{m.mail_dns_now({ value: c.from })}
							</span>
						{/if}
						{#if c.to !== null}
							<span class="line-clamp-2 font-mono text-sm break-all">{c.to}</span>
						{/if}
					</li>
				{/each}
			</ul>
		</FormDialog>
	{/if}
{/if}
