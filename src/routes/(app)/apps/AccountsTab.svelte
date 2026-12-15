<script lang="ts">
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import GithubIcon from '@lucide/svelte/icons/folder-git-2';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import DangerIconButton from '#lib/components/app/DangerIconButton.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import ListHeader from '#lib/components/app/ListHeader.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import RowTitle from '#lib/components/app/RowTitle.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { actionUrl } from '#lib/action-url.js';
	import { formatDateTime } from '#lib/format.js';
	import type { GitAccountView } from '#lib/git-accounts.js';
	import { matchesQuery } from '#lib/filter.js';
	import * as m from '#lib/paraglide/messages.js';
	import { postAction } from '#lib/post-action.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import AddButton from '#lib/components/app/AddButton.svelte';

	let { accounts, onadd }: { accounts: readonly GitAccountView[]; onadd: () => void } = $props();

	let query = $state('');
	const visible = $derived(accounts.filter((a) => matchesQuery(query, a.login, a.name)));
	let checking = $state<string | null>(null);
	let removing = $state<GitAccountView | null>(null);
	const act = (name: string): string => actionUrl(page.url.search, name);

	async function recheck(a: GitAccountView): Promise<void> {
		checking = a.id;
		try {
			const r = await postAction(act('recheckAccount'), { id: a.id });
			if (!r.ok) toast.error(r.error);
			else if ((r.data.account as { status?: string } | undefined)?.status === 'invalid')
				toast.warning(m.git_accounts_recheck_invalid({ login: a.login }));
			else toast.success(m.git_accounts_recheck_done({ login: a.login }));
		} finally {
			checking = null;
		}
	}
</script>

<Card.Root>
	<ListHeader title={m.git_accounts_title()} description={m.git_accounts_desc()}>
		{#if accounts.length > 0}
			<SearchField id="account-filter" label={m.git_accounts_filter_label()} bind:value={query} />
		{/if}
		<RefreshButton scope="apps" />
		<AddButton label={m.git_accounts_add()} onclick={onadd} />
	</ListHeader>
	<Card.Content>
		{#if accounts.length === 0}
			<EmptyState
				icon={GithubIcon}
				title={m.git_accounts_empty_title()}
				description={m.git_accounts_empty_desc()}
			/>
		{:else if visible.length === 0}
			<EmptyState title={m.filter_empty_title()} description={m.filter_empty_desc()} />
		{:else}
			<Table.Root aria-label={m.git_accounts_title()} data-testid="git-accounts">
				<Table.Header>
					<Table.Row>
						<Table.Head>{m.git_accounts_col_account()}</Table.Head>
						<Table.Head class="max-sm:hidden">{m.git_accounts_col_token()}</Table.Head>
						<Table.Head class="max-sm:hidden">{m.git_accounts_col_checked()}</Table.Head>
						<Table.Head class="text-right">
							<span class="sr-only">{m.apps_col_actions()}</span>
						</Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each visible as a (a.id)}
						<Table.Row data-testid="git-account-row" data-login={a.login}>
							<Table.Cell class="w-full max-w-0 min-w-0 pr-4">
								<div class="flex min-w-0 flex-col gap-1.5">
									<RowTitle
										name={a.login}
										href="https://github.com/{a.login}"
										external
										icon={GithubIcon}
									>
										<span data-testid="account-status" data-status={a.status}>
											<StatusBadge
												tone={a.status === 'ok' ? 'ok' : 'err'}
												text={a.status === 'ok'
													? m.git_accounts_status_ok()
													: m.git_accounts_status_invalid()}
											/>
										</span>
									</RowTitle>
									{#if a.name}
										<span class="text-sm text-muted-foreground">{a.name}</span>
									{/if}
								</div>
							</Table.Cell>
							<Table.Cell class="text-sm whitespace-nowrap max-sm:hidden">
								<div class="flex flex-col gap-1">
									<span>
										{a.tokenKind === 'pat'
											? m.git_accounts_kind_pat()
											: m.git_accounts_kind_oauth()}
									</span>
									<span class="text-xs text-muted-foreground">
										{#if a.scopes.length}
											<code>{a.scopes.join(', ')}</code>
										{:else}
											{m.git_accounts_scopes_fine()}
										{/if}
									</span>
								</div>
							</Table.Cell>
							<Table.Cell class="text-sm whitespace-nowrap text-muted-foreground max-sm:hidden">
								{a.checkedAt ? formatDateTime(a.checkedAt) : m.apps_value_none()}
							</Table.Cell>
							<Table.Cell class="text-right whitespace-nowrap">
								<div class="flex justify-end gap-1">
									<LoadingButton
										type="button"
										variant="outline"
										size="icon"
										class="tap"
										loading={checking === a.id}
										aria-label={m.git_accounts_recheck({ login: a.login })}
										title={m.git_accounts_recheck({ login: a.login })}
										onclick={() => void recheck(a)}
									>
										{#if checking !== a.id}<RefreshCwIcon />{/if}
									</LoadingButton>
									<DangerIconButton
										label={m.git_accounts_remove({ login: a.login })}
										onclick={() => (removing = a)}
									/>
								</div>
							</Table.Cell>
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		{/if}
	</Card.Content>
</Card.Root>

{#if removing}
	{@const target = removing}
	<FormDialog
		bind:open={() => removing !== null, (v) => (removing = v ? removing : null)}
		danger
		title={m.git_accounts_remove_title({ login: target.login })}
		description={m.git_accounts_remove_desc({ apps: target.apps })}
		action={act('removeAccount')}
		fields={{ id: target.id }}
		submitLabel={m.git_accounts_remove_submit()}
		onsuccess={() => {
			toast.success(m.git_accounts_remove_done({ login: target.login }));
			removing = null;
		}}
	/>
{/if}
