<script lang="ts">
	import KeyRoundIcon from '@lucide/svelte/icons/key-round';
	import LockKeyholeIcon from '@lucide/svelte/icons/lock-keyhole';
	import ShieldIcon from '@lucide/svelte/icons/shield';
	import ShieldOffIcon from '@lucide/svelte/icons/shield-off';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import UsersIcon from '@lucide/svelte/icons/users';
	import * as Card from '#lib/components/ui/card/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import type { ActiveSecurity, UserView } from '#lib/security.js';
	import * as m from '#lib/paraglide/messages.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import ListHeader from '#lib/components/app/ListHeader.svelte';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';

	let {
		users,
		active = $bindable(null),
		keysUser = $bindable(null)
	}: { users: readonly UserView[]; active: ActiveSecurity; keysUser: string | null } = $props();
</script>

{#snippet userCell(u: UserView)}
	<span class="font-medium break-all">{u.name}</span>
	<span class="hidden text-sm text-muted-foreground md:inline">
		{m.security_user_uid({ uid: u.uid })}
	</span>
	<span class="text-sm text-muted-foreground md:hidden">
		{m.security_user_meta({ uid: u.uid, count: u.keys })}
	</span>
{/snippet}

{#snippet sudoCell(u: UserView)}
	<span data-testid="user-sudo" data-sudo={u.sudo}>
		<StatusBadge
			tone={u.sudo ? 'info' : 'muted'}
			text={u.sudo ? m.security_sudo_yes() : m.security_sudo_no()}
		/>
	</span>
{/snippet}

<Card.Root>
	<ListHeader title={m.security_users_title()} description={m.security_users_desc()}>
		<RefreshButton scope="security" />
		<AddButton label={m.security_user_add()} onclick={() => (active = { kind: 'addUser' })} />
	</ListHeader>
	<Card.Content>
		{#if users.length === 0}
			<EmptyState
				icon={UsersIcon}
				title={m.security_users_empty_title()}
				description={m.security_users_empty_desc()}
			/>
		{:else}
			<RecordTable
				label={m.security_users_table()}
				testid="users-table"
				items={users}
				rowKey={(u: UserView) => u.name}
				row={(u: UserView) => ({ 'data-testid': 'user-row', 'data-name': u.name })}
				columns={[
					{ label: m.security_col_user(), main: true, wrap: true, cell: userCell },
					{ label: m.security_col_sudo(), cell: sudoCell },
					{
						label: m.security_col_keys(),
						hideBelow: 'md',
						text: (u: UserView) => m.security_keys_count({ count: u.keys })
					}
				]}
			>
				{#snippet actions(u: UserView)}
					<RowMenu label={m.security_user_menu({ name: u.name })}>
						<RowMenuItem
							icon={LockKeyholeIcon}
							label={m.security_user_password()}
							onselect={() => (active = { kind: 'password', user: u })}
						/>
						{#if u.sudo}
							<RowMenuItem
								icon={ShieldOffIcon}
								label={m.security_user_sudo_revoke()}
								disabled={!u.canRevoke}
								onselect={() => (active = { kind: 'sudo', user: u, sudo: false })}
							/>
						{:else}
							<RowMenuItem
								icon={ShieldIcon}
								label={m.security_user_sudo_grant()}
								onselect={() => (active = { kind: 'sudo', user: u, sudo: true })}
							/>
						{/if}
						<RowMenuItem
							icon={KeyRoundIcon}
							label={m.security_user_keys()}
							onselect={() => (keysUser = u.name)}
						/>
						{#if u.canDelete}
							<RowMenuItem
								icon={Trash2Icon}
								label={m.security_user_delete()}
								danger
								onselect={() => (active = { kind: 'deleteUser', user: u })}
							/>
						{/if}
					</RowMenu>
				{/snippet}
			</RecordTable>
		{/if}
	</Card.Content>
</Card.Root>
