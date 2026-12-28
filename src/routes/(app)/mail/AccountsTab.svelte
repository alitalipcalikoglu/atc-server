<script lang="ts">
	// Mail › Mailboxes: the mailboxes, their passwords and size limits, and what a phone or a
	// computer is set up with.
	import GaugeIcon from '@lucide/svelte/icons/gauge';
	import InboxIcon from '@lucide/svelte/icons/inbox';
	import KeyRoundIcon from '@lucide/svelte/icons/key-round';
	import SmartphoneIcon from '@lucide/svelte/icons/smartphone';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import CopyButton from '#lib/components/app/CopyButton.svelte';
	import NewPasswordFields from '#lib/components/app/NewPasswordFields.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import SizeField from '#lib/components/app/SizeField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import ViewDialog from '#lib/components/app/ViewDialog.svelte';
	import { addressQuery } from '#lib/address-query.js';
	import { act } from '#lib/action-url.js';
	import { diskLimitValue } from '#lib/apps.js';
	import { dialogsOf } from '#lib/dialogs.js';
	import { formatBytes } from '#lib/format.js';
	import {
		MAIL_PASSWORD_MIN,
		mailDomainOf,
		type MailAccountView,
		type MailView
	} from '#lib/mail.js';
	import * as m from '#lib/paraglide/messages.js';
	import { toastSaved } from '#lib/saved-toast.js';

	let {
		mail,
		server,
		sizes
	}: {
		mail: MailView;
		server: NonNullable<MailView['server']>;
		/** Bytes by address; null while the mail server cannot be asked. */
		sizes: Record<string, number> | null;
	} = $props();

	type Active =
		| { kind: 'add' }
		| { kind: 'connect' | 'password' | 'quota' | 'remove'; account: MailAccountView }
		| null;
	/** The names most apps read; each app's own guide has the last word. */
	const appValues = (address: string): string =>
		[
			`SMTP_HOST=${server.hostname}`,
			'SMTP_PORT=587',
			'SMTP_SECURE=false',
			`SMTP_USER=${address}`,
			'SMTP_PASSWORD=',
			`SMTP_FROM=${address}`
		].join('\n');
	let active = $state<Active>(null);
	const dialogs = dialogsOf(
		() => active,
		() => (active = null)
	);
	let query = $state(addressQuery());
	let domain = $state('');
	let quota = $state('');
	let quotaUnit = $state<'MB' | 'GB'>('GB');

	const show = (a: NonNullable<Active>): void => {
		const limit = diskLimitValue(a.kind === 'quota' ? a.account.quotaMb : null);
		[quota, quotaUnit] = [limit.diskLimit, limit.diskLimitUnit];
		domain = mail.domains[0]?.domain ?? '';
		active = a;
	};
	const quotaText = (a: MailAccountView): string =>
		a.quotaMb === null ? m.mail_quota_none() : formatBytes(a.quotaMb * 1024 * 1024);
	const usedText = (a: MailAccountView): string => {
		const used = sizes?.[a.address];
		if (used === undefined) return m.mail_used_unknown();
		if (a.quotaMb === null) return formatBytes(used);
		const percent = Math.round((used / (a.quotaMb * 1024 * 1024)) * 100);
		return m.mail_used_of({ used: formatBytes(used), percent });
	};
</script>

<SectionCard title={m.mail_tab_accounts()} description={m.mail_accounts_desc()}>
	{#snippet tools()}
		<SearchField
			count={mail.accounts.length}
			id="mail-account-filter"
			label={m.mail_accounts_filter()}
			bind:value={query}
		/>
		<RefreshButton scope="mail" />
		<AddButton
			label={m.mail_account_add()}
			testid="mail-account-add"
			disabled={!mail.domains.length}
			onclick={() => show({ kind: 'add' })}
		/>
	{/snippet}
	<RecordTable
		label={m.mail_tab_accounts()}
		testid="mail-accounts"
		items={mail.accounts}
		empty={{
			icon: InboxIcon,
			title: m.mail_accounts_empty_title(),
			description: m.mail_accounts_empty_desc()
		}}
		{query}
		match={(a: MailAccountView) => [a.address]}
		rowKey={(a: MailAccountView) => a.address}
		row={(a: MailAccountView) => ({ 'data-testid': 'mail-account-row', 'data-name': a.address })}
		columns={[
			{
				label: m.mail_col_address(),
				main: true,
				wrap: true,
				text: (a: MailAccountView) => a.address
			},
			{ label: m.mail_used(), text: usedText },
			{ label: m.mail_quota(), hideBelow: 'sm', text: quotaText }
		]}
	>
		{#snippet actions(a: MailAccountView)}
			<RowMenu label={m.mail_row_menu({ name: a.address })}>
				<RowMenuItem
					icon={SmartphoneIcon}
					label={m.mail_connect()}
					onselect={() => show({ kind: 'connect', account: a })}
				/>
				<RowMenuItem
					icon={KeyRoundIcon}
					label={m.mail_password_change()}
					onselect={() => show({ kind: 'password', account: a })}
				/>
				<RowMenuItem
					icon={GaugeIcon}
					label={m.mail_quota_change()}
					onselect={() => show({ kind: 'quota', account: a })}
				/>
				<RowMenuItem
					icon={Trash2Icon}
					label={m.mail_account_remove()}
					danger
					onselect={() => show({ kind: 'remove', account: a })}
				/>
			</RowMenu>
		{/snippet}
	</RecordTable>
</SectionCard>

{#snippet quotaField(errors: Record<string, string>)}
	<SizeField
		id="mail-quota"
		name="quota"
		label={m.mail_quota()}
		help={m.mail_quota_help()}
		bind:value={quota}
		bind:unit={quotaUnit}
		error={errors.quota}
	/>
{/snippet}
{#snippet passwordField(errors: Record<string, string>)}
	<NewPasswordFields
		idPrefix="mail-"
		label={m.mail_password()}
		confirmLabel={m.mail_password_confirm()}
		help={m.mail_password_help({ min: MAIL_PASSWORD_MIN })}
		{errors}
	/>
{/snippet}

{#if active?.kind === 'add'}
	<FormDialog
		bind:open={dialogs.add.open}
		title={m.mail_account_add_title()}
		description={m.mail_account_add_desc()}
		action={act('accountAdd')}
		submitLabel={m.mail_add_submit()}
		onsuccess={(d: Record<string, unknown>) => toastSaved(d, m.mail_account_added())}
	>
		{#snippet children(errors: Record<string, string>)}
			<TextField
				id="mail-name"
				name="name"
				label={m.mail_name()}
				help={m.mail_name_help()}
				maxlength={64}
				error={errors.name}
				required
			/>
			<SelectField
				id="mail-domain"
				name="domain"
				label={m.mail_domain()}
				options={mail.domains.map((d) => ({ value: d.domain, label: d.domain }))}
				bind:value={domain}
				error={errors.domain}
			/>
			{@render passwordField(errors)}
			{@render quotaField(errors)}
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'connect'}
	<ViewDialog
		bind:open={dialogs.connect.open}
		title={m.mail_connect_title()}
		description={m.mail_connect_desc()}
		testid="mail-connect"
	>
		<KeyValue
			items={[
				{ label: m.mail_connect_user(), value: active.account.address, mono: true },
				{ label: m.mail_connect_password(), value: m.mail_connect_password_value() },
				{ label: m.mail_connect_in(), value: server.hostname, mono: true },
				{ label: m.mail_connect_in_port(), value: '993, SSL/TLS' },
				{ label: m.mail_connect_out(), value: server.hostname, mono: true },
				{ label: m.mail_connect_out_port(), value: '465, SSL/TLS' }
			]}
		/>
		<Muted>{m.mail_connect_note()}</Muted>
		<div class="flex min-w-0 flex-col gap-1.5">
			<p class="text-sm font-medium">{m.mail_connect_apps()}</p>
			<Muted>{m.mail_connect_apps_desc()}</Muted>
			<div class="flex min-w-0 items-start gap-2">
				<pre
					class="min-w-0 flex-1 rounded-md border bg-muted px-3 py-2 text-sm wrap-anywhere whitespace-pre-wrap"
					data-testid="mail-app-values">{appValues(active.account.address)}</pre>
				<CopyButton value={appValues(active.account.address)} label={m.mail_connect_apps()} />
			</div>
		</div>
	</ViewDialog>
{:else if active?.kind === 'password'}
	<FormDialog
		bind:open={dialogs.password.open}
		title={m.mail_password_title()}
		description={m.mail_password_desc({ address: active.account.address })}
		action={act('accountPassword')}
		fields={{ address: active.account.address }}
		submitLabel={m.action_save()}
		onsuccess={(d: Record<string, unknown>) => toastSaved(d, m.mail_password_changed())}
	>
		{#snippet children(errors: Record<string, string>)}{@render passwordField(errors)}{/snippet}
	</FormDialog>
{:else if active?.kind === 'quota'}
	<FormDialog
		bind:open={dialogs.quota.open}
		title={m.mail_quota_title()}
		description={m.mail_quota_desc({ address: active.account.address })}
		action={act('accountQuota')}
		fields={{ address: active.account.address }}
		submitLabel={m.action_save()}
		onsuccess={(d: Record<string, unknown>) => toastSaved(d, m.mail_quota_changed())}
	>
		{#snippet children(errors: Record<string, string>)}{@render quotaField(errors)}{/snippet}
	</FormDialog>
{:else if active?.kind === 'remove'}
	<FormDialog
		bind:open={dialogs.remove.open}
		danger
		title={m.mail_account_remove_title()}
		description={m.mail_account_remove_desc({
			address: active.account.address,
			domain: mailDomainOf(active.account.address)
		})}
		action={act('accountRemove')}
		fields={{ address: active.account.address }}
		submitLabel={m.mail_delete_submit()}
		onsuccess={(d: Record<string, unknown>) => toastSaved(d, m.mail_account_removed())}
	/>
{/if}
