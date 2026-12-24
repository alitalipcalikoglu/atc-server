<script lang="ts">
	import { addressQuery } from '#lib/address-query.js';
	import { act } from '#lib/action-url.js';
	import { toast } from '#lib/toast.js';
	import RepoIcon from '@lucide/svelte/icons/folder-git-2';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import DangerIconButton from '#lib/components/app/DangerIconButton.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import RowTitle from '#lib/components/app/RowTitle.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { formatDateTime } from '#lib/format.js';
	import { accountLabel, type GitAccountView } from '#lib/git-accounts.js';
	import * as m from '#lib/paraglide/messages.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import Muted from '#lib/components/app/Muted.svelte';

	let { accounts, onadd }: { accounts: readonly GitAccountView[]; onadd: () => void } = $props();

	let query = $state(addressQuery());
	const verbs = new RowActions();
	let removing = $state<GitAccountView | null>(null);

	const recheck = (a: GitAccountView) =>
		verbs.run(
			'recheckAccount',
			{ id: a.id },
			(data) => {
				if ((data.account as { status?: string } | undefined)?.status !== 'invalid')
					return m.git_accounts_recheck_done({ login: a.login });
				toast.warning(m.git_accounts_recheck_invalid({ login: a.login }));
			},
			{ key: a.id }
		);
</script>

{#snippet accountsColAccountCell(a: GitAccountView)}
	<RowTitle name={accountLabel(a)} href="{a.baseUrl}/{a.login}" external icon={RepoIcon}>
		<span data-testid="account-status" data-status={a.status}>
			<StatusBadge
				tone={a.status === 'ok' ? 'ok' : 'err'}
				text={a.status === 'ok' ? m.git_accounts_status_ok() : m.git_accounts_status_invalid()}
			/>
		</span>
	</RowTitle>
	{#if a.name}
		<Muted as="span">{a.name}</Muted>
	{/if}
{/snippet}

{#snippet accountsColTokenCell(a: GitAccountView)}
	<div class="flex flex-col gap-1">
		<span>
			{a.tokenKind === 'pat' ? m.git_accounts_kind_pat() : m.git_accounts_kind_oauth()}
		</span>
		<span class="text-xs text-muted-foreground">
			{#if a.scopes.length}
				<code>{a.scopes.join(', ')}</code>
			{:else}
				{m.git_accounts_scopes_fine()}
			{/if}
		</span>
	</div>
{/snippet}

<SectionCard title={m.git_accounts_title()} description={m.git_accounts_desc()}>
	{#snippet tools()}
		<SearchField
			count={accounts.length}
			id="account-filter"
			label={m.git_accounts_filter_label()}
			bind:value={query}
		/>
		<RefreshButton scope="apps" />
		<AddButton label={m.git_accounts_add()} onclick={onadd} />
	{/snippet}

	<RecordTable
		label={m.git_accounts_title()}
		testid="git-accounts"
		items={accounts}
		empty={{
			icon: RepoIcon,
			title: m.git_accounts_empty_title(),
			description: m.git_accounts_empty_desc()
		}}
		{query}
		match={(a: GitAccountView) => [a.login, a.name, a.baseUrl]}
		rowKey={(a: GitAccountView) => a.id}
		row={(a: GitAccountView) => ({ 'data-testid': 'git-account-row', 'data-login': a.login })}
		columns={[
			{ label: m.git_accounts_col_account(), main: true, cell: accountsColAccountCell },
			{ label: m.git_accounts_col_token(), hideBelow: 'sm', cell: accountsColTokenCell },
			{
				label: m.git_accounts_col_checked(),
				hideBelow: 'sm',
				muted: true,
				text: (a: GitAccountView) =>
					a.checkedAt ? formatDateTime(a.checkedAt) : m.apps_value_none()
			}
		]}
	>
		{#snippet actions(a: GitAccountView)}
			<LoadingButton
				type="button"
				variant="outline"
				size="icon"
				class="tap"
				loading={verbs.busy(a.id)}
				aria-label={m.git_accounts_recheck({ login: a.login })}
				title={m.git_accounts_recheck({ login: a.login })}
				onclick={() => void recheck(a)}
			>
				{#if !verbs.busy(a.id)}<RefreshCwIcon />{/if}
			</LoadingButton>
			<DangerIconButton
				label={m.git_accounts_remove({ login: a.login })}
				onclick={() => (removing = a)}
			/>
		{/snippet}
	</RecordTable>
</SectionCard>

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
