<script lang="ts">
	// Where the files come from: a repository of a connected account, an address, or an archive. Every
	// form that asks it renders this one (new app, the source cards of an app and of a site).
	import type { Replies } from '#lib/api-replies.js';
	import { untrack } from 'svelte';
	import ComboboxField from '#lib/components/app/ComboboxField.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import SegmentedControl from '#lib/components/app/SegmentedControl.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import SwitchField from '#lib/components/app/SwitchField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import type { SourceValues } from '#lib/apps.js';
	import {
		accountLabel,
		type AccountOption,
		type BranchOption,
		type RepoOption
	} from '#lib/git-accounts.js';
	import { Latest } from '#lib/latest.js';
	import { track } from '#lib/loading.svelte.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		values = $bindable(),
		accounts = [],
		errors = {},
		idPrefix,
		archive = false,
		submodules = true
	}: {
		values: SourceValues;
		accounts?: readonly AccountOption[];
		errors?: Record<string, string>;
		/** Distinguishes element ids when two forms can be on screen. */
		idPrefix: string;
		/** An uploaded archive is a choice too. */
		archive?: boolean;
		/** The private submodules switch here; the new app window has it in its advanced settings. */
		submodules?: boolean;
	} = $props();

	const sourceOptions = $derived([
		...(accounts.length ? [{ value: 'account' as const, label: m.apps_source_account() }] : []),
		{ value: 'git' as const, label: m.apps_source_git() },
		...(archive ? [{ value: 'archive' as const, label: m.apps_source_archive() }] : [])
	]);
	const accountOptions = $derived(accounts.map((a) => ({ value: a.id, label: accountLabel(a) })));

	// An account: the repositories of the picked account, then the branches of the picked repository
	let repos = $state<RepoOption[]>([]);
	let branches = $state<BranchOption[]>([]);
	let loadingRepos = $state(false);
	let loadingBranches = $state(false);
	let accountError = $state<string | null>(null);
	const repoOptions = $derived(
		repos.map((r) => ({
			value: r.fullName,
			label: r.fullName,
			hint: r.private ? m.apps_field_repo_private() : undefined
		}))
	);
	// a branch that is gone, or beyond what was listed, stays chosen until another one is picked
	const branchOptions = $derived(
		[
			...(values.branch && !branches.some((b) => b.name === values.branch) ? [values.branch] : []),
			...branches.map((b) => b.name)
		].map((name) => ({ value: name, label: name }))
	);

	// the account may be preselected by the dialog: load its repositories whenever it changes
	let loadedFor = '';
	let touched = untrack(() => !values.repo);
	$effect(() => {
		const accountId = values.sourceKind === 'account' ? values.accountId : '';
		if (accountId === loadedFor) return;
		loadedFor = accountId;
		untrack(() => {
			// the first load may be of a source that is already saved: its repository stays chosen
			if (touched) values.repo = '';
			touched = true;
			void loadRepos(accountId);
		});
	});

	// the lists belong to the account and the repository chosen last, whichever answer comes last
	const reposAsked = new Latest();
	const branchesAsked = new Latest();
	async function loadRepos(accountId: string): Promise<void> {
		repos = [];
		branches = [];
		accountError = null;
		branchesAsked.cancel();
		loadingBranches = false;
		if (!accountId) {
			reposAsked.cancel();
			loadingRepos = false;
			return;
		}
		loadingRepos = true;
		try {
			const got = await reposAsked.run(async (signal) => {
				const res = await track(
					fetch(`/api/git/repos?account=${encodeURIComponent(accountId)}`, { signal })
				);
				const data = (await res.json()) as Partial<Replies['git/repos']> & { error?: string };
				return { ok: res.ok, data };
			});
			if (!got) return;
			const { ok, data } = got.value;
			if (!ok || !data.repos) accountError = data.error ?? m.apps_error_invalid();
			else {
				repos = data.repos;
				if (values.repo) void loadBranches(values.repo, values.branch);
			}
		} catch {
			accountError = m.apps_error_invalid();
		} finally {
			if (!reposAsked.busy) loadingRepos = false;
		}
	}
	async function loadBranches(fullName: string, keep = ''): Promise<void> {
		branches = [];
		accountError = null;
		const repo = repos.find((r) => r.fullName === fullName);
		if (!repo) {
			branchesAsked.cancel();
			loadingBranches = false;
			return;
		}
		values.branch = keep || repo.defaultBranch;
		loadingBranches = true;
		try {
			const got = await branchesAsked.run(async (signal) => {
				const res = await track(
					fetch(
						`/api/git/branches?account=${encodeURIComponent(values.accountId)}&repo=${encodeURIComponent(fullName)}`,
						{ signal }
					)
				);
				const data = (await res.json()) as Partial<Replies['git/branches']> & { error?: string };
				return { ok: res.ok, data };
			});
			if (!got) return;
			const { ok, data } = got.value;
			if (!ok || !data.branches) accountError = data.error ?? m.apps_error_invalid();
			else branches = data.branches;
		} catch {
			accountError = m.apps_error_invalid();
		} finally {
			if (!branchesAsked.busy) loadingBranches = false;
		}
	}
</script>

<div class="flex min-w-0 flex-col gap-1.5">
	<span class="text-sm leading-none font-medium">{m.apps_field_source()}</span>
	<input type="hidden" name="sourceKind" value={values.sourceKind} />
	<div>
		<SegmentedControl
			value={values.sourceKind}
			options={sourceOptions}
			label={m.apps_field_source()}
			onchange={(v: SourceValues['sourceKind']) => (values.sourceKind = v)}
		/>
	</div>
	{#if values.sourceKind === 'archive'}
		<Muted>{m.apps_source_archive_help()}</Muted>
	{:else if values.sourceKind === 'account'}
		<Muted>{m.apps_source_account_help()}</Muted>
	{/if}
</div>
{#if values.sourceKind === 'account'}
	<SelectField
		id="{idPrefix}-account"
		name="accountId"
		label={m.apps_field_account()}
		options={accountOptions}
		error={errors.accountId}
		bind:value={values.accountId}
	/>
	<!-- the repository takes three quarters of the row, its branch the rest -->
	<div class="grid min-w-0 gap-4 sm:grid-cols-4">
		<div class="min-w-0 sm:col-span-3">
			<ComboboxField
				id="{idPrefix}-repo"
				name="repo"
				label={m.apps_field_repo()}
				options={repoOptions}
				placeholder={m.apps_field_repo_placeholder()}
				emptyText={m.apps_field_repo_empty()}
				loadingText={m.apps_field_repo_loading()}
				loading={loadingRepos}
				disabled={!values.accountId}
				error={errors.repo ?? accountError ?? undefined}
				bind:value={values.repo}
				onchange={(v: string) => void loadBranches(v)}
			/>
		</div>
		<div class="min-w-0">
			{#if branches.length > 0}
				<SelectField
					id="{idPrefix}-branch"
					name="branch"
					label={m.sites_source_branch()}
					options={branchOptions}
					error={errors.branch}
					bind:value={values.branch}
				/>
			{:else}
				<TextField
					id="{idPrefix}-branch"
					name="branch"
					label={m.sites_source_branch()}
					placeholder={loadingBranches ? m.apps_field_branch_loading() : undefined}
					error={errors.branch}
					bind:value={values.branch}
					required
				/>
			{/if}
		</div>
	</div>
	{#if submodules}
		<SwitchField
			id="{idPrefix}-submodules"
			name="submodules"
			values={['1', '0']}
			label={m.apps_field_submodules()}
			help={m.apps_field_submodules_help()}
			bind:checked={values.submodules}
		/>
	{/if}
{:else if values.sourceKind === 'git'}
	<div class="grid min-w-0 gap-4 sm:grid-cols-4">
		<div class="min-w-0 sm:col-span-3">
			<TextField
				id="{idPrefix}-url"
				name="url"
				label={m.sites_source_url()}
				help={m.sites_source_url_help()}
				error={errors.url}
				bind:value={values.url}
				required
			/>
		</div>
		<div class="min-w-0">
			<TextField
				id="{idPrefix}-branch"
				name="branch"
				label={m.sites_source_branch()}
				error={errors.branch}
				bind:value={values.branch}
				required
			/>
		</div>
	</div>
{/if}
