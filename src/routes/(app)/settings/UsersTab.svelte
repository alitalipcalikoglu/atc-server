<script lang="ts">
	// Settings › Users: who has an account and what it may do, and the invitations still open.
	import LogOutIcon from '@lucide/svelte/icons/log-out';
	import MailIcon from '@lucide/svelte/icons/mail';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import UserCogIcon from '@lucide/svelte/icons/user-cog';
	import { ROLES, type Role } from '#lib/access.js';
	import type { AccountView, InviteView } from '#lib/accounts.js';
	import { act } from '#lib/action-url.js';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import CommandBlock from '#lib/components/app/CommandBlock.svelte';
	import DangerIconButton from '#lib/components/app/DangerIconButton.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { dialogsOf } from '#lib/dialogs.js';
	import { formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import { toast } from '#lib/toast.js';

	let {
		users
	}: { users: { accounts: AccountView[]; invites: InviteView[]; own: number; hours: number } } =
		$props();

	type Active =
		| { kind: 'invite' }
		| { kind: 'link'; username: string; link: string }
		| { kind: 'withdraw'; invite: InviteView }
		| { kind: 'role' | 'sessions' | 'delete'; account: AccountView }
		| null;
	let active = $state<Active>(null);
	const dialogs = dialogsOf(
		() => active,
		() => (active = null)
	);

	const roleLabels: Record<Role, () => string> = {
		admin: m.users_role_admin,
		viewer: m.users_role_viewer
	};
	const roleHelp: Record<Role, () => string> = {
		admin: m.users_role_admin_help,
		viewer: m.users_role_viewer_help
	};
	const roleOptions = ROLES.map((value) => ({ value, label: roleLabels[value]() }));
	let username = $state('');
	let role = $state<Role>('viewer');
	const start = (): void => {
		username = '';
		role = 'viewer';
		active = { kind: 'invite' };
	};
	const changeRole = (account: AccountView): void => {
		role = account.role;
		active = { kind: 'role', account };
	};
</script>

{#snippet nameCell(a: AccountView)}
	<div class="flex flex-wrap items-center gap-2">
		<span class="font-medium break-words">{a.username}</span>
		{#if a.id === users.own}<StatusBadge tone="info" text={m.users_you()} />{/if}
	</div>
	<Muted as="span">
		{a.lastSeenAt
			? m.sessions_last_seen({ date: formatDateTime(a.lastSeenAt) })
			: m.users_not_signed_in()}
	</Muted>
{/snippet}

{#snippet roleCell(r: { role: Role })}
	<StatusBadge tone={r.role === 'admin' ? 'ok' : 'muted'} text={roleLabels[r.role]()} />
{/snippet}

<SectionCard title={m.users_title()} description={m.users_desc()}>
	{#snippet tools()}
		<RefreshButton scope="settings" />
		<AddButton label={m.users_invite()} testid="user-invite" onclick={start} />
	{/snippet}
	<RecordTable
		label={m.users_title()}
		testid="users"
		items={users.accounts}
		rowKey={(a: AccountView) => a.id}
		row={(a: AccountView) => ({ 'data-testid': 'user-row', 'data-name': a.username })}
		columns={[
			{ label: m.auth_username_label(), main: true, wrap: true, cell: nameCell },
			{ label: m.users_col_role(), cell: roleCell },
			{
				label: m.users_col_two_step(),
				hideBelow: 'md',
				text: (a: AccountView) => (a.totpEnabled ? m.users_two_step_on() : m.users_two_step_off())
			},
			{
				label: m.users_col_created(),
				hideBelow: 'lg',
				text: (a: AccountView) => formatDateTime(a.createdAt)
			}
		]}
	>
		{#snippet actions(a: AccountView)}
			{#if a.id !== users.own}
				<RowMenu label={m.sites_row_menu({ name: a.username })}>
					<RowMenuItem icon={UserCogIcon} label={m.users_role()} onselect={() => changeRole(a)} />
					{#if a.sessions > 0}
						<RowMenuItem
							icon={LogOutIcon}
							label={m.users_sessions()}
							onselect={() => (active = { kind: 'sessions', account: a })}
						/>
					{/if}
					<RowMenuItem
						icon={Trash2Icon}
						label={m.users_delete()}
						danger
						onselect={() => (active = { kind: 'delete', account: a })}
					/>
				</RowMenu>
			{/if}
		{/snippet}
	</RecordTable>
</SectionCard>

{#if users.invites.length > 0}
	<SectionCard title={m.users_invites_title()} description={m.users_invites_desc()}>
		{#snippet tools()}<RefreshButton scope="settings" />{/snippet}
		<RecordTable
			label={m.users_invites_title()}
			testid="invites"
			items={users.invites}
			empty={{ icon: MailIcon, title: m.users_invites_title(), description: '' }}
			rowKey={(i: InviteView) => i.id}
			row={(i: InviteView) => ({ 'data-testid': 'invite-row', 'data-name': i.username })}
			columns={[
				{
					label: m.auth_username_label(),
					main: true,
					wrap: true,
					text: (i: InviteView) => i.username
				},
				{ label: m.users_col_role(), cell: roleCell },
				{
					label: m.users_col_expires(),
					hideBelow: 'md',
					text: (i: InviteView) => formatDateTime(i.expiresAt)
				}
			]}
		>
			{#snippet actions(i: InviteView)}
				<DangerIconButton
					label={m.users_withdraw_label({ name: i.username })}
					onclick={() => (active = { kind: 'withdraw', invite: i })}
				/>
			{/snippet}
		</RecordTable>
	</SectionCard>
{/if}

{#snippet roleField(error?: string)}
	<SelectField
		id="user-role"
		name="role"
		label={m.users_col_role()}
		help={roleHelp[role]()}
		options={roleOptions}
		bind:value={role}
		{error}
	/>
{/snippet}

{#if active?.kind === 'invite'}
	<FormDialog
		bind:open={dialogs.invite.open}
		title={m.users_invite_title()}
		description={m.users_invite_desc({ hours: users.hours })}
		action={act('userInvite')}
		submitLabel={m.users_invite_submit()}
		onsuccess={(data: Record<string, unknown>) => {
			if (typeof data.link === 'string')
				active = { kind: 'link', username: String(data.username), link: data.link };
		}}
	>
		{#snippet children(errors: Record<string, string>)}
			<TextField
				id="user-name"
				name="username"
				label={m.auth_username_label()}
				help={m.account_username_help()}
				maxlength={32}
				bind:value={username}
				error={errors.username}
				autocomplete="off"
				required
				autofocus
			/>
			{@render roleField(errors.role)}
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'link'}
	{@const shown = active}
	<Dialog.Root bind:open={dialogs.link.open}>
		<Dialog.Content>
			<Dialog.Header>
				<Dialog.Title>{m.users_link_title({ name: shown.username })}</Dialog.Title>
				<Dialog.Description>{m.users_link_desc({ hours: users.hours })}</Dialog.Description>
			</Dialog.Header>
			<div class="flex min-w-0 flex-col gap-4" data-testid="invite-link">
				<Notice tone="warn" title={m.users_link_once_title()}>{m.users_link_once_desc()}</Notice>
				<CommandBlock command={shown.link} label={m.users_link_copy()} />
			</div>
			<Dialog.Footer>
				<Button variant="secondary" class="tap" onclick={() => (active = null)}>
					{m.users_link_close()}
				</Button>
			</Dialog.Footer>
		</Dialog.Content>
	</Dialog.Root>
{:else if active?.kind === 'withdraw'}
	{@const i = active.invite}
	<FormDialog
		bind:open={dialogs.withdraw.open}
		danger
		title={m.users_withdraw_title({ name: i.username })}
		description={m.users_withdraw_desc()}
		action={act('userWithdraw')}
		fields={{ id: i.id }}
		submitLabel={m.users_withdraw_submit()}
		onsuccess={() => toast.success(m.users_withdrawn({ name: i.username }))}
	/>
{:else if active?.kind === 'role'}
	{@const a = active.account}
	<FormDialog
		bind:open={dialogs.role.open}
		title={m.users_role_title({ name: a.username })}
		description={m.users_role_desc()}
		action={act('userRole')}
		fields={{ id: String(a.id) }}
		submitLabel={m.users_role_submit()}
		onsuccess={() => toast.success(m.users_role_done({ name: a.username }))}
	>
		{#snippet children(errors: Record<string, string>)}{@render roleField(errors.role)}{/snippet}
	</FormDialog>
{:else if active?.kind === 'sessions'}
	{@const a = active.account}
	<FormDialog
		bind:open={dialogs.sessions.open}
		danger
		title={m.users_sessions_title({ name: a.username })}
		description={m.users_sessions_desc({ count: a.sessions })}
		action={act('userSessions')}
		fields={{ id: String(a.id) }}
		submitLabel={m.users_sessions_submit()}
		onsuccess={() => toast.success(m.users_sessions_done({ name: a.username }))}
	/>
{:else if active?.kind === 'delete'}
	{@const a = active.account}
	<FormDialog
		bind:open={dialogs.delete.open}
		danger
		title={m.users_delete_title({ name: a.username })}
		description={m.users_delete_desc()}
		action={act('userDelete')}
		fields={{ id: String(a.id) }}
		submitLabel={m.users_delete_submit()}
		onsuccess={() => toast.success(m.users_deleted({ name: a.username }))}
	/>
{/if}
