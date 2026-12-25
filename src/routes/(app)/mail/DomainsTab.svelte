<script lang="ts">
	// Mail › Domains: the domains the mail server takes mail for.
	import GlobeIcon from '@lucide/svelte/icons/globe';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { act } from '#lib/action-url.js';
	import { dialogsOf } from '#lib/dialogs.js';
	import type { MailDomainView, MailView } from '#lib/mail.js';
	import * as m from '#lib/paraglide/messages.js';
	import { toastSaved } from '#lib/saved-toast.js';

	let {
		mail,
		onjob
	}: { mail: MailView; onjob: (title: string, data: Record<string, unknown>) => void } = $props();

	type Active = { kind: 'add' } | { kind: 'remove'; domain: string } | null;
	let active = $state<Active>(null);
	const dialogs = dialogsOf(
		() => active,
		() => (active = null)
	);
</script>

<SectionCard title={m.mail_tab_domains()} description={m.mail_domains_desc()}>
	{#snippet tools()}
		<RefreshButton scope="mail" />
		<AddButton
			label={m.mail_domain_add()}
			testid="mail-domain-add"
			onclick={() => (active = { kind: 'add' })}
		/>
	{/snippet}
	<RecordTable
		label={m.mail_tab_domains()}
		testid="mail-domains"
		items={mail.domains}
		empty={{
			icon: GlobeIcon,
			title: m.mail_domains_empty_title(),
			description: m.mail_domains_empty_desc()
		}}
		rowKey={(d: MailDomainView) => d.domain}
		row={(d: MailDomainView) => ({ 'data-testid': 'mail-domain-row', 'data-name': d.domain })}
		columns={[
			{ label: m.mail_domain(), main: true, wrap: true, text: (d: MailDomainView) => d.domain },
			{ label: m.mail_accounts(), text: (d: MailDomainView) => String(d.accounts) },
			{ label: m.mail_alias(), hideBelow: 'sm', text: (d: MailDomainView) => String(d.aliases) }
		]}
	>
		{#snippet actions(d: MailDomainView)}
			<RowMenu label={m.mail_row_menu({ name: d.domain })}>
				<RowMenuItem
					icon={Trash2Icon}
					label={m.mail_domain_remove()}
					danger
					onselect={() => (active = { kind: 'remove', domain: d.domain })}
				/>
			</RowMenu>
		{/snippet}
	</RecordTable>
</SectionCard>

{#if active?.kind === 'add'}
	<FormDialog
		bind:open={dialogs.add.open}
		title={m.mail_domain_add_title()}
		description={m.mail_domain_add_desc()}
		action={act('domainAdd')}
		submitLabel={m.mail_add_submit()}
		onsuccess={(d: Record<string, unknown>) => toastSaved(d, m.mail_domain_added())}
	>
		{#snippet children(errors: Record<string, string>)}
			<TextField
				id="mail-new-domain"
				name="domain"
				label={m.mail_domain()}
				help={m.mail_domain_help()}
				maxlength={253}
				error={errors.domain}
				required
			/>
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'remove'}
	<FormDialog
		bind:open={dialogs.remove.open}
		danger
		title={m.mail_domain_remove_title()}
		description={active.domain === mail.domains[0]?.domain
			? m.mail_domain_remove_main_desc({ domain: active.domain })
			: m.mail_domain_remove_desc({ domain: active.domain })}
		action={act('domainRemove')}
		fields={{ domain: active.domain }}
		submitLabel={m.mail_delete_submit()}
		onsuccess={(d: Record<string, unknown>) => {
			if (typeof d.jobId === 'string') onjob(m.mail_job_start(), d);
			else toastSaved(d, m.mail_domain_removed());
		}}
	/>
{/if}
