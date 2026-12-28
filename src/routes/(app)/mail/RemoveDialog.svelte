<script lang="ts">
	// The removal of the mail server: what goes with it, the mailboxes only when they are to go, and
	// the DNS records that lead to it, shown before they are removed.
	import DialogLoading from '#lib/components/app/DialogLoading.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import SwitchField from '#lib/components/app/SwitchField.svelte';
	import { act } from '#lib/action-url.js';
	import type { Replies } from '#lib/api-replies.js';
	import { getJson } from '#lib/get-json.js';
	import { Latest } from '#lib/latest.js';
	import type { MailDnsRemoval } from '#lib/mail.js';
	import * as m from '#lib/paraglide/messages.js';
	import DnsChanges from './DnsChanges.svelte';

	let {
		open = $bindable(),
		hostname,
		accounts,
		onsuccess
	}: {
		open: boolean;
		hostname: string;
		accounts: number;
		onsuccess: (data: Record<string, unknown>) => void;
	} = $props();
	let removeData = $state(false);
	let removeDns = $state(true);
	let dns = $state.raw<MailDnsRemoval | null>(null);
	let failed = $state<string | null>(null);
	const latest = new Latest();
	async function load(): Promise<void> {
		const got = await latest
			.run((signal) => getJson<Replies['mail/dns/removal']>('/api/mail/dns/removal', { signal }))
			.catch(() => ({ value: { error: m.form_send_failed() } }));
		if (!got) return;
		if ('view' in got.value) dns = got.value.view;
		else failed = got.value.error;
	}
	$effect(() => {
		void load();
		return () => latest.cancel();
	});
	const error = $derived(failed ?? dns?.error ?? null);
	/** Records the panel can remove; none while the provider does not answer. */
	const going = $derived(error === null ? (dns?.changes ?? []) : []);
	const left = $derived([...(error === null ? [] : (dns?.changes ?? [])), ...(dns?.byHand ?? [])]);
</script>

<FormDialog
	bind:open
	danger
	title={m.mail_remove_title()}
	description={m.mail_remove_desc({ host: hostname })}
	action={act('remove')}
	fields={{
		stamp: dns?.stamp ?? '',
		...(going.length ? {} : { removeDns: 'false' })
	}}
	disabled={dns === null && failed === null}
	submitLabel={m.mail_remove_submit()}
	{onsuccess}
>
	<SwitchField
		id="mail-remove-data"
		name="removeData"
		values={['true', 'false']}
		label={m.mail_remove_data()}
		help={removeData ? m.mail_remove_data_on({ count: accounts }) : m.mail_remove_data_off()}
		bind:checked={removeData}
	/>
	{#if dns === null && failed === null}
		<DialogLoading />
	{/if}
	{#if error !== null}
		<Notice tone="warn" title={m.mail_remove_dns_error()}>{error}</Notice>
	{/if}
	{#if going.length}
		<SwitchField
			id="mail-remove-dns"
			name="removeDns"
			values={['true', 'false']}
			label={m.mail_remove_dns({ count: going.length })}
			help={removeDns ? m.mail_remove_dns_on() : m.mail_remove_dns_off()}
			bind:checked={removeDns}
		/>
		{#if removeDns}<DnsChanges
				label={m.mail_remove_dns({ count: going.length })}
				changes={going}
				testid="mail-remove-records"
			/>{/if}
	{/if}
	{#if left.length}
		<Muted>{m.mail_remove_dns_by_hand()}</Muted>
		<DnsChanges label={m.mail_remove_dns_by_hand()} changes={left} testid="mail-remove-by-hand" />
	{/if}
</FormDialog>
