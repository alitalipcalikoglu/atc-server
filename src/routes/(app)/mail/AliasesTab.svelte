<script lang="ts">
	// Mail › Aliases: addresses without a mailbox, whose mail goes to other addresses.
	import AtSignIcon from '@lucide/svelte/icons/at-sign';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import { addressQuery } from '#lib/address-query.js';
	import { act } from '#lib/action-url.js';
	import { dialogsOf } from '#lib/dialogs.js';
	import { mailDomainOf, type MailAliasView, type MailView } from '#lib/mail.js';
	import * as m from '#lib/paraglide/messages.js';
	import { toastSaved } from '#lib/saved-toast.js';

	let { mail }: { mail: MailView } = $props();

	type Active =
		{ kind: 'edit'; alias: MailAliasView | null } | { kind: 'remove'; alias: MailAliasView } | null;
	let active = $state<Active>(null);
	const dialogs = dialogsOf(
		() => active,
		() => (active = null)
	);
	let query = $state(addressQuery());
	let domain = $state('');
	let targets = $state('');
	const targetsText = (a: MailAliasView): string => a.targets.join(', ');
	const edit = (alias: MailAliasView | null): void => {
		domain = mail.domains[0]?.domain ?? '';
		targets = alias?.targets.join('\n') ?? '';
		active = { kind: 'edit', alias };
	};
	/** An alias is posted as the form of a new one posts it: name and domain apart. */
	const partsOf = (source: string): Record<string, string> => {
		const of = mailDomainOf(source);
		return { edit: 'true', name: source.slice(0, -of.length - 1), domain: of };
	};
</script>

<!-- on a phone the targets sit under the address: side by side both broke in the middle of a word -->
{#snippet addressCell(a: MailAliasView)}
	<span class="break-words">{a.source}</span>
	<div class="sm:hidden"><Muted as="span">{targetsText(a)}</Muted></div>
{/snippet}

<SectionCard title={m.mail_tab_aliases()} description={m.mail_aliases_desc()}>
	{#snippet tools()}
		<SearchField
			count={mail.aliases.length}
			id="mail-alias-filter"
			label={m.mail_aliases_filter()}
			bind:value={query}
		/>
		<RefreshButton scope="mail" />
		<AddButton
			label={m.mail_alias_add()}
			testid="mail-alias-add"
			disabled={!mail.domains.length}
			onclick={() => edit(null)}
		/>
	{/snippet}
	<RecordTable
		label={m.mail_tab_aliases()}
		testid="mail-aliases"
		items={mail.aliases}
		empty={{
			icon: AtSignIcon,
			title: m.mail_aliases_empty_title(),
			description: m.mail_aliases_empty_desc()
		}}
		{query}
		match={(a: MailAliasView) => [a.source, ...a.targets]}
		rowKey={(a: MailAliasView) => a.source}
		row={(a: MailAliasView) => ({ 'data-testid': 'mail-alias-row', 'data-name': a.source })}
		columns={[
			{ label: m.mail_col_address(), main: true, wrap: true, cell: addressCell },
			{ label: m.mail_alias_targets(), wrap: true, hideBelow: 'sm', text: targetsText }
		]}
	>
		{#snippet actions(a: MailAliasView)}
			<RowMenu label={m.mail_row_menu({ name: a.source })}>
				<RowMenuItem icon={PencilIcon} label={m.action_edit()} onselect={() => edit(a)} />
				<RowMenuItem
					icon={Trash2Icon}
					label={m.mail_alias_remove()}
					danger
					onselect={() => (active = { kind: 'remove', alias: a })}
				/>
			</RowMenu>
		{/snippet}
	</RecordTable>
</SectionCard>

{#if active?.kind === 'edit'}
	{@const alias = active.alias}
	<FormDialog
		bind:open={dialogs.edit.open}
		title={alias ? m.mail_alias_edit_title() : m.mail_alias_add_title()}
		description={alias
			? m.mail_alias_edit_desc({ address: alias.source })
			: m.mail_alias_add_desc()}
		action={act('aliasSave')}
		fields={alias ? partsOf(alias.source) : { edit: 'false' }}
		submitLabel={alias ? m.action_save() : m.mail_add_submit()}
		onsuccess={(d: Record<string, unknown>) =>
			toastSaved(d, alias ? m.mail_alias_saved() : m.mail_alias_added())}
	>
		{#snippet children(errors: Record<string, string>)}
			{#if !alias}
				<TextField
					id="mail-alias-name"
					name="name"
					label={m.mail_name()}
					help={m.mail_name_help()}
					maxlength={64}
					error={errors.name}
					required
				/>
				<SelectField
					id="mail-alias-domain"
					name="domain"
					label={m.mail_domain()}
					options={mail.domains.map((d) => ({ value: d.domain, label: d.domain }))}
					bind:value={domain}
					error={errors.domain}
				/>
			{/if}
			<TextareaField
				id="mail-alias-targets"
				name="targets"
				label={m.mail_alias_targets()}
				help={m.mail_alias_targets_help()}
				rows={3}
				mono
				bind:value={targets}
				error={errors.targets}
			/>
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'remove'}
	<FormDialog
		bind:open={dialogs.remove.open}
		danger
		title={m.mail_alias_remove_title()}
		description={m.mail_alias_remove_desc({
			address: active.alias.source,
			targets: active.alias.targets.join(', ')
		})}
		action={act('aliasRemove')}
		fields={{ source: active.alias.source }}
		submitLabel={m.mail_delete_submit()}
		onsuccess={(d: Record<string, unknown>) => toastSaved(d, m.mail_alias_removed())}
	/>
{/if}
