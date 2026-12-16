<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import ArrowDownIcon from '@lucide/svelte/icons/arrow-down';
	import ArrowUpIcon from '@lucide/svelte/icons/arrow-up';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import XIcon from '@lucide/svelte/icons/x';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import GitSourceCard from '#lib/components/app/GitSourceCard.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { actionUrl } from '#lib/action-url.js';
	import { commitState, moveStep, type RecipeDraft } from '#lib/apps.js';
	import type { DeploySource } from '#lib/apps.js';
	import type { PackageScript } from '#lib/server/app-scripts.js';
	import PlayIcon from '@lucide/svelte/icons/play';
	import * as Table from '#lib/components/ui/table/index.js';
	import * as m from '#lib/paraglide/messages.js';
	import { shortCommit } from '#lib/sites.js';

	type Step = { name: string; command: string; timeoutMs: number };

	let {
		appName,
		appUser,
		source,
		recipe,
		scripts,
		lastCommit,
		onjob,
		onarchive
	}: {
		appName: string;
		appUser: string;
		source: DeploySource;
		recipe: readonly Step[];
		/** package.json scripts of the current release; [] without a release or a package.json. */
		scripts: readonly PackageScript[];
		lastCommit: string | null;
		/** Opens the job dialog; `title` names a job that is not a deploy. */
		onjob: (jobId: string, title?: string) => void;
		onarchive: () => void;
	} = $props();

	let runningScript = $state<PackageScript | null>(null);

	const git = $derived(source?.kind === 'git' ? source : null);
	let confirming = $state(false);
	let checking = $state(false);
	let checked = $state<{ head: string | null; deployed: string | null } | null>(null);
	let checkError = $state<string | null>(null);

	let counter = 0;
	let steps = $state<RecipeDraft[]>(untrack(() => recipe.map((r) => ({ ...r, id: counter++ }))));
	let saving = $state(false);
	let recipeError = $state<string | null>(null);
	const recipeJson = $derived(
		JSON.stringify(steps.map(({ name, command, timeoutMs }) => ({ name, command, timeoutMs })))
	);

	const verdict = $derived(checked ? commitState(checked.head, checked.deployed) : null);
	const act = (name: string): string => actionUrl(page.url.search, name);
</script>

<GitSourceCard {source} description={m.apps_source_desc()} idPrefix="app" />

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.apps_deploy_title()}</h2></Card.Title>
		<Card.Description>{m.apps_deploy_desc()}</Card.Description>
	</Card.Header>
	<Card.Content class="flex flex-col gap-4">
		<div class="flex flex-wrap items-center gap-2">
			<Button type="button" class="tap" disabled={!git} onclick={() => (confirming = true)}>
				{m.apps_deploy_git()}
			</Button>
			<Button type="button" variant="secondary" class="tap" onclick={onarchive}>
				{m.apps_deploy_archive()}
			</Button>
			<form
				method="POST"
				action={act('check')}
				use:enhance={() => {
					checking = true;
					checkError = null;
					checked = null;
					return ({ result }) => {
						checking = false;
						const data = result.type === 'success' ? result.data : undefined;
						if (data?.ok)
							checked = {
								head: typeof data.head === 'string' ? data.head : null,
								deployed: typeof data.deployed === 'string' ? data.deployed : null
							};
						else checkError = typeof data?.error === 'string' ? data.error : m.apps_error_invalid();
					};
				}}
			>
				<LoadingButton
					type="submit"
					variant="secondary"
					class="tap"
					disabled={!git}
					loading={checking}
				>
					{m.apps_check()}
				</LoadingButton>
			</form>
		</div>
		{#if !git}
			<p class="text-sm text-muted-foreground">{m.apps_deploy_no_source()}</p>
		{/if}
		<FormError message={checkError ?? undefined} />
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
					<span class="text-sm text-muted-foreground">
						{m.apps_check_deployed({ commit: shortCommit(lastCommit) })}
					</span>
				{/if}
			</div>
		{/if}
	</Card.Content>
</Card.Root>

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.apps_recipe_title()}</h2></Card.Title>
		<Card.Description>{m.apps_recipe_desc()}</Card.Description>
	</Card.Header>
	<Card.Content class="flex flex-col gap-4">
		<FormError message={recipeError ?? undefined} />
		{#if steps.length === 0}
			<p class="text-sm text-muted-foreground">{m.apps_recipe_empty()}</p>
		{/if}
		<ol class="flex min-w-0 flex-col gap-4" aria-label={m.apps_recipe_title()}>
			{#each steps as step, i (step.id)}
				<li
					class="grid min-w-0 gap-3 rounded-md border p-3 sm:grid-cols-[1fr_2fr_auto]"
					data-testid="recipe-step"
				>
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
		</ol>
		<div class="flex flex-wrap items-center gap-2">
			<Button
				type="button"
				variant="secondary"
				class="tap"
				onclick={() =>
					(steps = [...steps, { id: counter++, name: '', command: '', timeoutMs: 600_000 }])}
			>
				<PlusIcon />{m.apps_recipe_add()}
			</Button>
			<form
				method="POST"
				action={act('recipe')}
				use:enhance={() => {
					saving = true;
					recipeError = null;
					return async ({ result, update }) => {
						saving = false;
						const data = result.type === 'success' ? result.data : undefined;
						if (data?.ok) {
							await update({ reset: false });
							toast.success(m.apps_recipe_saved());
						} else
							recipeError = typeof data?.error === 'string' ? data.error : m.apps_error_invalid();
					};
				}}
			>
				<input type="hidden" name="recipe" value={recipeJson} />
				<LoadingButton type="submit" variant="secondary" class="tap" loading={saving}>
					{m.apps_recipe_save()}
				</LoadingButton>
			</form>
		</div>
	</Card.Content>
</Card.Root>

<Card.Root data-testid="app-scripts">
	<Card.Header>
		<Card.Title><h2>{m.apps_scripts_title()}</h2></Card.Title>
		<Card.Description>{m.apps_scripts_desc()}</Card.Description>
	</Card.Header>
	<Card.Content>
		{#if scripts.length === 0}
			<p class="text-sm text-muted-foreground">{m.apps_scripts_empty()}</p>
		{:else}
			<Table.Root aria-label={m.apps_scripts_title()}>
				<Table.Header>
					<Table.Row>
						<Table.Head>{m.apps_scripts_col_name()}</Table.Head>
						<Table.Head class="hidden sm:table-cell">{m.apps_scripts_col_command()}</Table.Head>
						<Table.Head class="text-right">
							<span class="sr-only">{m.sessions_col_actions()}</span>
						</Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each scripts as s (s.name)}
						<Table.Row data-script={s.name}>
							<Table.Cell class="font-mono text-sm">{s.name}</Table.Cell>
							<Table.Cell
								class="hidden max-w-xs truncate font-mono text-sm text-muted-foreground sm:table-cell"
								title={s.command}
							>
								{s.command}
							</Table.Cell>
							<Table.Cell class="text-right">
								<Button
									type="button"
									variant="outline"
									size="sm"
									class="tap"
									onclick={() => (runningScript = s)}
								>
									<PlayIcon />{m.apps_scripts_run()}
								</Button>
							</Table.Cell>
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		{/if}
	</Card.Content>
</Card.Root>

<FormDialog
	open={runningScript !== null}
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
	description={m.apps_deploy_confirm_desc()}
	action={act('deploy')}
	submitLabel={m.apps_deploy_confirm()}
	onsuccess={(data: Record<string, unknown>) => {
		confirming = false;
		onjob(String(data.jobId));
	}}
/>
