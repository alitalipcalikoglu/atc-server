<script lang="ts">
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import { tick, untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { toast } from '#lib/toast.js';
	import ArrowDownIcon from '@lucide/svelte/icons/arrow-down';
	import ArrowUpIcon from '@lucide/svelte/icons/arrow-up';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import XIcon from '@lucide/svelte/icons/x';
	import { Button } from '#lib/components/ui/button/index.js';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import GitSourceCard from '#lib/components/app/GitSourceCard.svelte';
	import AutoDeployCard from '#lib/components/app/AutoDeployCard.svelte';
	import type { HookView } from '#lib/server/apps/deploy-hook-actions.js';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { act } from '#lib/action-url.js';
	import { commitState, moveStep, type RecipeDraft } from '#lib/apps.js';
	import type { DeploySource } from '#lib/apps.js';
	import type { AccountOption } from '#lib/git-accounts.js';
	import type { PackageScript } from '#lib/server/apps/app-scripts.js';
	import PlayIcon from '@lucide/svelte/icons/play';
	import * as m from '#lib/paraglide/messages.js';
	import { shortCommit } from '#lib/sites.js';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import Disclosure from '#lib/components/app/Disclosure.svelte';
	import { FormSubmit } from '#lib/form-submit.svelte.js';
	import SwitchControl from '#lib/components/app/SwitchControl.svelte';
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';
	import Muted from '#lib/components/app/Muted.svelte';

	type Step = { name: string; command: string; timeoutMs: number; enabled?: boolean };

	let {
		appName,
		appUser,
		source,
		accounts,
		recipe,
		startAfterDeploy,
		backupBeforeDeploy,
		zeroDowntime,
		healthChecked,
		dbSteps,
		startedWith,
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
		recipe: readonly Step[];
		/** The deploy ends by starting the new release (the fixed last step). */
		startAfterDeploy: boolean;
		/** The app's databases are saved before the steps run. */
		backupBeforeDeploy: boolean;
		/** The new release is checked beside the live one before the visitors get it. */
		zeroDowntime: boolean;
		/** The app has a health check: without one the switch does nothing. */
		healthChecked: boolean;
		/** Steps of this list that change a database. */
		dbSteps: readonly string[];
		/** What the last successful deploy started (`package.json`, `ecosystem.config.cjs (web)`…). */
		startedWith: string | null;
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

	let counter = 0;
	let steps = $state<RecipeDraft[]>(
		untrack(() => recipe.map((r) => ({ ...r, enabled: r.enabled !== false, id: counter++ })))
	);
	// the steps are shown from the start: what a deploy runs is read here more often than changed
	let recipeOpen = $state(true);
	const recipeSave = new FormSubmit({ onok: () => toast.success(m.apps_recipe_saved()) });
	const recipeJson = $derived(
		JSON.stringify(
			steps.map(({ name, command, timeoutMs, enabled }) => ({ name, command, timeoutMs, enabled }))
		)
	);

	let startOn = $state(untrack(() => startAfterDeploy));

	let recipeForm: HTMLFormElement | undefined = $state();
	async function setStart(on: boolean): Promise<void> {
		startOn = on;
		await tick();
		recipeForm?.requestSubmit();
	}
	/** A switch applies at once: a deploy right after it must not run the old list. */
	async function setEnabled(step: RecipeDraft, on: boolean): Promise<void> {
		step.enabled = on;
		await tick();
		recipeForm?.requestSubmit();
	}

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
	<SectionCard title={m.apps_recipe_title()} description={m.apps_recipe_desc()} layout="stack">
		<FormError message={recipeSave.error ?? undefined} />
		<Disclosure
			label={m.apps_recipe_show({ count: steps.length })}
			bind:open={recipeOpen}
			testid="recipe"
		>
			{#if steps.length === 0}
				<Muted>{m.apps_recipe_empty()}</Muted>
			{/if}
			<ol class="flex min-w-0 flex-col gap-4" aria-label={m.apps_recipe_title()}>
				{#each steps as step, i (step.id)}
					<li
						class="grid min-w-0 gap-3 rounded-md border p-3 sm:grid-cols-[auto_1fr_2fr_auto]"
						data-enabled={step.enabled}
						data-testid="recipe-step"
					>
						<div class="flex h-9 items-center self-end">
							<SwitchControl
								checked={step.enabled}
								disabled={recipeSave.busy}
								label={m.apps_recipe_enabled({ name: step.name })}
								title={step.enabled ? m.apps_recipe_on() : m.apps_recipe_off()}
								onchange={(on: boolean) => void setEnabled(step, on)}
							/>
						</div>
						<TextField
							id="recipe-name-{step.id}"
							name="step-name-{step.id}"
							label={m.apps_recipe_name()}
							bind:value={step.name}
						/>
						<TextField
							id="recipe-command-{step.id}"
							name="step-command-{step.id}"
							label={m.apps_recipe_command()}
							bind:value={step.command}
						/>
						<div class="flex items-end gap-1">
							<Button
								type="button"
								variant="outline"
								size="icon"
								class="tap"
								disabled={i === 0}
								aria-label={m.apps_recipe_up({ name: step.name })}
								onclick={() => (steps = moveStep(steps, i, -1))}
							>
								<ArrowUpIcon />
							</Button>
							<Button
								type="button"
								variant="outline"
								size="icon"
								class="tap"
								disabled={i === steps.length - 1}
								aria-label={m.apps_recipe_down({ name: step.name })}
								onclick={() => (steps = moveStep(steps, i, 1))}
							>
								<ArrowDownIcon />
							</Button>
							<Button
								type="button"
								variant="outline"
								size="icon"
								class="tap"
								aria-label={m.apps_recipe_remove({ name: step.name })}
								onclick={() => (steps = steps.filter((s) => s.id !== step.id))}
							>
								<XIcon />
							</Button>
						</div>
					</li>
				{/each}
				<!-- the start is not a recipe step: it always comes last and only switches on or off -->
				<li
					class="grid min-w-0 gap-3 rounded-md border border-dashed p-3 sm:grid-cols-[auto_1fr]"
					data-enabled={startOn}
					data-testid="recipe-start"
				>
					<div class="flex h-9 items-center">
						<SwitchControl
							checked={startOn}
							disabled={recipeSave.busy}
							label={m.apps_recipe_start_enabled()}
							title={startOn ? m.apps_recipe_on() : m.apps_recipe_off()}
							onchange={(on: boolean) => void setStart(on)}
						/>
					</div>
					<div class="flex min-w-0 flex-col gap-1">
						<span class="font-medium">{m.apps_recipe_start_name()}</span>
						{#if startOn}
							{#if startedWith}
								<Muted>{m.apps_recipe_start_with({ what: startedWith })}</Muted>
							{/if}
							<Muted>{m.apps_recipe_start_rule()}</Muted>
						{:else}
							<Muted>{m.apps_recipe_start_off()}</Muted>
						{/if}
					</div>
				</li>
			</ol>
			<div class="flex flex-wrap items-center gap-2">
				<Button
					type="button"
					variant="secondary"
					class="tap"
					onclick={() =>
						(steps = [
							...steps,
							{ id: counter++, name: '', command: '', timeoutMs: 600_000, enabled: true }
						])}
				>
					<PlusIcon />{m.apps_recipe_add()}
				</Button>
				<form
					bind:this={recipeForm}
					method="POST"
					action={act('recipe')}
					use:enhance={recipeSave.enhance}
				>
					<input type="hidden" name="recipe" value={recipeJson} />
					<input type="hidden" name="start" value={startOn ? 'on' : 'off'} />
					<LoadingButton type="submit" variant="secondary" class="tap" loading={recipeSave.busy}>
						{m.apps_recipe_save()}
					</LoadingButton>
				</form>
			</div>
		</Disclosure>
		<SwitchRow
			label={m.apps_backup_before()}
			description={dbSteps.length > 0 && !backupBeforeDeploy
				? m.apps_backup_before_found({ steps: dbSteps.join(', ') })
				: m.apps_backup_before_desc()}
			checked={backupBeforeDeploy}
			live={{
				action: 'backupBefore',
				fields: (on) => ({ value: String(on) }),
				done: (on) => (on ? m.apps_backup_before_on() : m.apps_backup_before_off())
			}}
		/>
		<SwitchRow
			label={m.apps_zero_downtime()}
			description={healthChecked ? m.apps_zero_downtime_desc() : m.apps_zero_downtime_no_health()}
			checked={zeroDowntime}
			live={{
				action: 'zeroDowntime',
				fields: (on) => ({ value: String(on) }),
				done: (on) => (on ? m.apps_zero_downtime_on() : m.apps_zero_downtime_off())
			}}
		/>
	</SectionCard>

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

<FormDialog
	bind:open={
		() => runningScript !== null,
		(v) => {
			if (!v) runningScript = null;
		}
	}
	title={m.apps_scripts_confirm_title({ name: runningScript?.name ?? '' })}
	description={m.apps_scripts_confirm_desc({
		command: runningScript?.command ?? '',
		user: appUser
	})}
	action={act('script')}
	fields={{ script: runningScript?.name ?? '' }}
	submitLabel={m.apps_scripts_confirm()}
	onsuccess={(data: Record<string, unknown>) => {
		const name = runningScript?.name ?? '';
		runningScript = null;
		onjob(String(data.jobId), m.apps_scripts_job_title({ name: appName, script: name }));
	}}
/>

<FormDialog
	bind:open={confirming}
	title={m.apps_deploy_confirm_title({ name: appName })}
	description={zeroDowntime && healthChecked
		? m.apps_deploy_confirm_zero_desc()
		: m.apps_deploy_confirm_desc()}
	action={act('deploy')}
	submitLabel={m.apps_deploy_confirm()}
	onsuccess={(data: Record<string, unknown>) => {
		confirming = false;
		onjob(String(data.jobId));
	}}
/>
