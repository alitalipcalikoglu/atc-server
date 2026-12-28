<script lang="ts">
	// What a deploy runs: the steps in their order, the start after them, and the two switches of the
	// deploy itself.
	import ArrowDownIcon from '@lucide/svelte/icons/arrow-down';
	import ArrowUpIcon from '@lucide/svelte/icons/arrow-up';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import XIcon from '@lucide/svelte/icons/x';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import Disclosure from '#lib/components/app/Disclosure.svelte';
	import SwitchControl from '#lib/components/app/SwitchControl.svelte';
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import { tick, untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { toast } from '#lib/toast.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { act } from '#lib/action-url.js';
	import { moveStep, type RecipeDraft, type RecipeView } from '#lib/apps.js';
	import { FormSubmit } from '#lib/form-submit.svelte.js';

	let {
		recipe
	}: {
		recipe: RecipeView;
	} = $props();

	let counter = 0;
	let steps = $state<RecipeDraft[]>(
		untrack(() => recipe.steps.map((r) => ({ ...r, enabled: r.enabled !== false, id: counter++ })))
	);
	// the steps are shown from the start: what a deploy runs is read here more often than changed
	let recipeOpen = $state(true);
	const recipeSave = new FormSubmit({
		revision: () => recipe.revision,
		onok: () => toast.success(m.apps_recipe_saved())
	});
	const recipeJson = $derived(
		JSON.stringify(
			steps.map(({ name, command, timeoutMs, enabled }) => ({ name, command, timeoutMs, enabled }))
		)
	);

	let startOn = $state(untrack(() => recipe.start));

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
</script>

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
						{#if recipe.startedWith}
							<Muted>{m.apps_recipe_start_with({ what: recipe.startedWith })}</Muted>
						{/if}
						<Muted>{recipe.php ? m.apps_recipe_start_php() : m.apps_recipe_start_rule()}</Muted>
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
		description={recipe.dbSteps.length > 0 && !recipe.backupBefore
			? m.apps_backup_before_found({ steps: recipe.dbSteps.join(', ') })
			: m.apps_backup_before_desc()}
		checked={recipe.backupBefore}
		live={{
			action: 'backupBefore',
			fields: (on) => ({ value: String(on) }),
			done: (on) => (on ? m.apps_backup_before_on() : m.apps_backup_before_off())
		}}
	/>
	<SwitchRow
		label={m.apps_zero_downtime()}
		description={recipe.healthChecked
			? m.apps_zero_downtime_desc()
			: m.apps_zero_downtime_no_health()}
		checked={recipe.zeroDowntime}
		live={{
			action: 'zeroDowntime',
			fields: (on) => ({ value: String(on) }),
			done: (on) => (on ? m.apps_zero_downtime_on() : m.apps_zero_downtime_off())
		}}
	/>
</SectionCard>
