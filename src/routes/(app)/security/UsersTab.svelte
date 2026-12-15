<script lang="ts">
	import EllipsisIcon from '@lucide/svelte/icons/ellipsis';
	import KeyRoundIcon from '@lucide/svelte/icons/key-round';
	import LockKeyholeIcon from '@lucide/svelte/icons/lock-keyhole';
	import ShieldIcon from '@lucide/svelte/icons/shield';
	import ShieldOffIcon from '@lucide/svelte/icons/shield-off';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import UsersIcon from '@lucide/svelte/icons/users';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import type { ActiveSecurity, UserView } from '#lib/security.js';
	import * as m from '#lib/paraglide/messages.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import ListHeader from '#lib/components/app/ListHeader.svelte';
	import AddButton from '#lib/components/app/AddButton.svelte';

	let {
		users,
		active = $bindable(null),
		keysUser = $bindable(null)
	}: { users: readonly UserView[]; active: ActiveSecurity; keysUser: string | null } = $props();
</script>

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
			<Table.Root aria-label={m.security_users_table()} data-testid="users-table">
				<Table.Header>
					<Table.Row>
						<Table.Head>{m.security_col_user()}</Table.Head>
						<Table.Head>{m.security_col_sudo()}</Table.Head>
						<Table.Head class="hidden md:table-cell">{m.security_col_keys()}</Table.Head>
						<Table.Head class="text-right">
							<span class="sr-only">{m.security_col_actions()}</span>
						</Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each users as u (u.name)}
						<Table.Row data-testid="user-row" data-name={u.name}>
							<Table.Cell class="w-full max-w-0 min-w-0 pr-4 whitespace-normal">
								<div class="flex min-w-0 flex-col">
									<span class="font-medium break-all">{u.name}</span>
									<span class="hidden text-sm text-muted-foreground md:inline">
										{m.security_user_uid({ uid: u.uid })}
									</span>
									<span class="text-sm text-muted-foreground md:hidden">
										{m.security_user_meta({ uid: u.uid, count: u.keys })}
									</span>
								</div>
							</Table.Cell>
							<Table.Cell>
								<span data-testid="user-sudo" data-sudo={u.sudo}>
									<StatusBadge
										tone={u.sudo ? 'info' : 'muted'}
										text={u.sudo ? m.security_sudo_yes() : m.security_sudo_no()}
									/>
								</span>
							</Table.Cell>
							<Table.Cell class="hidden text-sm md:table-cell">
								{m.security_keys_count({ count: u.keys })}
							</Table.Cell>
							<Table.Cell class="text-right whitespace-nowrap">
								<DropdownMenu.Root>
									<DropdownMenu.Trigger>
										{#snippet child({ props })}
											<Button
												{...props}
												variant="outline"
												size="icon"
												class="tap whitespace-nowrap"
												aria-label={m.security_user_menu({ name: u.name })}
											>
												<EllipsisIcon />
											</Button>
										{/snippet}
									</DropdownMenu.Trigger>
									<DropdownMenu.Content align="end" class="w-auto min-w-44">
										<DropdownMenu.Item
											class="tap whitespace-nowrap"
											onSelect={() => (active = { kind: 'password', user: u })}
										>
											<LockKeyholeIcon />{m.security_user_password()}
										</DropdownMenu.Item>
										{#if u.sudo}
											<DropdownMenu.Item
												class="tap whitespace-nowrap"
												disabled={!u.canRevoke}
												onSelect={() => (active = { kind: 'sudo', user: u, sudo: false })}
											>
												<ShieldOffIcon />{m.security_user_sudo_revoke()}
											</DropdownMenu.Item>
										{:else}
											<DropdownMenu.Item
												class="tap whitespace-nowrap"
												onSelect={() => (active = { kind: 'sudo', user: u, sudo: true })}
											>
												<ShieldIcon />{m.security_user_sudo_grant()}
											</DropdownMenu.Item>
										{/if}
										<DropdownMenu.Item
											class="tap whitespace-nowrap"
											onSelect={() => (keysUser = u.name)}
										>
											<KeyRoundIcon />{m.security_user_keys()}
										</DropdownMenu.Item>
										{#if u.canDelete}
											<DropdownMenu.Separator />
											<DropdownMenu.Item
												class="tap"
												variant="destructive"
												onSelect={() => (active = { kind: 'deleteUser', user: u })}
											>
												<Trash2Icon />{m.security_user_delete()}
											</DropdownMenu.Item>
										{/if}
									</DropdownMenu.Content>
								</DropdownMenu.Root>
							</Table.Cell>
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		{/if}
	</Card.Content>
</Card.Root>
