<script lang="ts">
	// Deploying an app: its source, a deploy by hand or by itself, what a deploy runs, and the scripts
	// of its package.json.
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import GitSourceCard from '#lib/components/app/GitSourceCard.svelte';
	import AutoDeployCard from '#lib/components/app/AutoDeployCard.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import PlayIcon from '@lucide/svelte/icons/play';
	import * as m from '#lib/paraglide/messages.js';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import { enhance } from '$app/forms';
	import { Button } from '#lib/components/ui/button/index.js';
	import type { HookView } from '#lib/server/apps/deploy-hook-actions.js';
	import { act } from '#lib/action-url.js';
	import { commitState, type DeploySource, type RecipeView } from '#lib/apps.js';
	import type { AccountOption } from '#lib/git-accounts.js';
	import type { PackageScript } from '#lib/server/apps/app-scripts.js';
	import { shortCommit } from '#lib/sites.js';
	import { FormSubmit } from '#lib/form-submit.svelte.js';
	import RecipeCard from './RecipeCard.svelte';

	let {
		appName,
		appUser,
		source,
		accounts,
		recipe,
		scripts,
		lastCommit,
		hook,
		onjob,
		onarchive
	}: {
		appName: string;
		appUser: string;
		source: DeploySource;
		accounts: readonly AccountOption[];
		recipe: RecipeView;
		/** package.json scripts of the current release; [] without a release or a package.json. */
		scripts: readonly PackageScript[];
		lastCommit: string | null;
		hook: HookView | null;
		/** Opens the job dialog; `title` names a job that is not a deploy. */
		onjob: (jobId: string, title?: string) => void;
		onarchive: () => void;
	} = $props();

	let runningScript = $state<PackageScript | null>(null);

	const git = $derived(source?.kind === 'git' ? source : null);
	let confirming = $state(false);
	const check = new FormSubmit({
		refresh: 'never',
		onstart: () => (checked = null),
		onok: (data) => {
			checked = {
				head: typeof data.head === 'string' ? data.head : null,
				deployed: typeof data.deployed === 'string' ? data.deployed : null
			};
		}
	});
	let checked = $state<{ head: string | null; deployed: string | null } | null>(null);

	const verdict = $derived(checked ? commitState(checked.head, checked.deployed) : null);
</script>

<GitSourceCard {source} {accounts} description={m.apps_source_desc()} idPrefix="app" />

<!-- deploying by hand on the left, the automatic deploy beside it -->
<CardGrid>
	<SectionCard title={m.apps_deploy_title()} description={m.apps_deploy_desc()} layout="stack">
		<div class="flex flex-wrap items-center gap-2">
			<Button type="button" class="tap" disabled={!git} onclick={() => (confirming = true)}>
				{m.apps_deploy_git()}
			</Button>
			<Button type="button" variant="secondary" class="tap" onclick={onarchive}>
				{m.apps_deploy_archive()}
			</Button>
			<form method="POST" action={act('check')} use:enhance={check.enhance}>
				<LoadingButton
					type="submit"
					variant="secondary"
					class="tap"
					disabled={!git}
					loading={check.busy}
				>
					{m.apps_check()}
				</LoadingButton>
			</form>
		</div>
		{#if !git}
			<Muted>{m.apps_deploy_no_source()}</Muted>
		{/if}
		<FormError message={check.error ?? undefined} />
		{#if checked && verdict}
			<div
				class="flex flex-wrap items-center gap-2"
				data-testid="check-result"
				data-state={verdict}
			>
				{#if verdict === 'current'}
					<StatusBadge tone="ok" text={m.apps_check_current()} />
				{:else if verdict === 'behind'}
					<StatusBadge
						tone="warn"
						text={m.apps_check_behind({ commit: shortCommit(checked.head) })}
					/>
				{:else if verdict === 'never'}
					<StatusBadge
						tone="info"
						text={m.apps_check_never({ commit: shortCommit(checked.head) })}
					/>
				{:else}
					<StatusBadge tone="muted" text={m.apps_check_unknown()} />
				{/if}
				{#if lastCommit}
					<Muted as="span">
						{m.apps_check_deployed({ commit: shortCommit(lastCommit) })}
					</Muted>
				{/if}
			</div>
		{/if}
	</SectionCard>

	{#if hook}<AutoDeployCard {hook} branch={git?.branch ?? null} />{/if}
</CardGrid>

<!-- the steps a deploy runs, the package.json scripts beside them -->
<CardGrid>
	<RecipeCard {recipe} />

	<SectionCard
		title={m.apps_scripts_title()}
		description={m.apps_scripts_desc()}
		data-testid="app-scripts"
	>
		{#snippet tools()}
			<RefreshButton scope="app" />
		{/snippet}
		{#if scripts.length === 0}
			<Muted>{m.apps_scripts_empty()}</Muted>
		{:else}
			<RecordTable
				label={m.apps_scripts_title()}
				items={scripts}
				rowKey={(s: PackageScript) => s.name}
				row={(s: PackageScript) => ({ 'data-script': s.name })}
				columns={[
					{
						label: m.apps_scripts_col_name(),
						main: true,
						mono: true,
						text: (s: PackageScript) => s.name
					},
					{
						label: m.apps_scripts_col_command(),
						hideBelow: 'sm',
						mono: true,
						muted: true,
						truncate: true,
						title: (s: PackageScript) => s.command,
						text: (s: PackageScript) => s.command
					}
				]}
			>
				{#snippet actions(s: PackageScript)}
					<Button
						type="button"
						variant="outline"
						size="sm"
						class="tap"
						onclick={() => (runningScript = s)}
					>
						<PlayIcon />{m.apps_scripts_run()}
					</Button>
				{/snippet}
			</RecordTable>
		{/if}
	</SectionCard>
</CardGrid>

{#if runningScript}
	{@const script = runningScript}
	<FormDialog
		bind:open={() => true, (o) => !o && (runningScript = null)}
		title={m.apps_scripts_confirm_title({ name: script.name })}
		description={m.apps_scripts_confirm_desc({ command: script.command, user: appUser })}
		action={act('script')}
		fields={{ script: script.name }}
		submitLabel={m.apps_scripts_confirm()}
		onjob={(id: string) =>
			onjob(id, m.apps_scripts_job_title({ name: appName, script: script.name }))}
	/>
{/if}

<FormDialog
	bind:open={confirming}
	title={m.apps_deploy_confirm_title({ name: appName })}
	description={recipe.zeroDowntime && recipe.healthChecked
		? m.apps_deploy_confirm_zero_desc()
		: m.apps_deploy_confirm_desc()}
	action={act('deploy')}
	submitLabel={m.apps_deploy_confirm()}
	onjob={(id: string) => onjob(id)}
/>
