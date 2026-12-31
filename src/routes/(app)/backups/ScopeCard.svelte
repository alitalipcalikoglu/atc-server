<script lang="ts">
	// What a backup takes beyond the switches: more folders, what is left out, and the whole of it.
	import FolderSearchIcon from '@lucide/svelte/icons/folder-search';
	import { enhance } from '$app/forms';
	import { toast } from '#lib/toast.js';
	import FormError from '#lib/components/app/FormError.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import PathPickerDialog from '#lib/components/app/PathPickerDialog.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import { act } from '#lib/action-url.js';
	import type { BackupData } from '#lib/server/backup/backup-view.js';
	import * as m from '#lib/paraglide/messages.js';
	import { syncForm } from '#lib/form-sync.svelte.js';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { FormSubmit } from '#lib/form-submit.svelte.js';
	import { shortList } from '#lib/short-list.js';
	let { data }: { data: BackupData } = $props();

	const plan = $derived(data.plan);
	const scope = new FormSubmit({ onok: () => toast.success(m.backup_scope_saved()) });

	let extraPaths = $state('');
	let exclude = $state('');
	// which textarea the path picker appends to
	let picker = $state<'extraPaths' | 'exclude' | null>(null);
	const appendLine = (text: string, line: string): string =>
		text.split('\n').includes(line)
			? text
			: text.trim() === ''
				? line
				: `${text.trimEnd()}\n${line}`;
	function picked(path: string): void {
		if (picker === 'extraPaths') extraPaths = appendLine(extraPaths, path);
		else if (picker === 'exclude') exclude = appendLine(exclude, path);
	}
	// the saved plan (or another tab's edit) refreshes the fields
	syncForm(
		() => plan,
		(p) => {
			extraPaths = p.extraPaths.join('\n');
			exclude = p.exclude.join('\n');
		}
	);
	const names = $derived(data.databases.map((d) => d.name));
</script>

<SectionCard
	title={m.backup_scope_title()}
	description={m.backup_scope_desc()}
	contentClass="flex flex-col gap-6"
>
	<form
		method="POST"
		action={act('plan')}
		class="flex flex-col gap-4"
		data-testid="plan-scope-form"
		use:enhance={scope.enhance}
	>
		<FormError message={scope.error ?? undefined} />
		<TextareaField
			id="plan-extra"
			name="extraPaths"
			label={m.backup_extra_label()}
			help={m.backup_extra_help()}
			error={scope.fieldErrors.extraPaths}
			mono
			bind:value={extraPaths}
		/>
		<div class="-mt-2">
			<Button
				type="button"
				variant="secondary"
				size="sm"
				class="tap"
				onclick={() => (picker = 'extraPaths')}
			>
				<FolderSearchIcon />{m.backup_extra_pick()}
			</Button>
		</div>
		<TextareaField
			id="plan-exclude"
			name="exclude"
			label={m.backup_exclude_label()}
			help={m.backup_exclude_help()}
			error={scope.fieldErrors.exclude}
			mono
			bind:value={exclude}
		/>
		<div class="-mt-2">
			<Button
				type="button"
				variant="secondary"
				size="sm"
				class="tap"
				onclick={() => (picker = 'exclude')}
			>
				<FolderSearchIcon />{m.backup_exclude_pick()}
			</Button>
		</div>
		<div class="flex justify-end">
			<LoadingButton type="submit" loading={scope.busy} class="tap">
				{m.backup_scope_save()}
			</LoadingButton>
		</div>
	</form>
	<div class="flex flex-col gap-2 border-t pt-4" data-testid="selection">
		<h3 class="text-sm font-medium">{m.backup_selection_title()}</h3>
		<KeyValue
			items={[
				{
					label: m.backup_selection_paths(),
					value: data.selection.paths.join(', '),
					mono: true
				},
				{
					label: m.backup_selection_databases(),
					value: plan.includeDatabases
						? names.length > 0
							? shortList(names)
							: m.backup_selection_none()
						: m.backup_selection_off()
				},
				{
					label: m.backup_selection_stacks(),
					value: plan.includeDocker
						? data.stacks.length > 0
							? shortList(
									data.stacks.map((s) =>
										s.store
											? m.backup_selection_store_app({ name: s.store, stack: s.name })
											: s.name
									)
								)
							: m.backup_selection_stacks_none()
						: m.backup_selection_off()
				},
				{
					label: m.backup_selection_excludes(),
					value: data.selection.exclude.join(', '),
					mono: true
				}
			]}
		/>
	</div>
</SectionCard>

<PathPickerDialog
	bind:open={() => picker !== null, (v) => (v ? undefined : (picker = null))}
	title={picker === 'exclude' ? m.backup_exclude_pick_title() : m.backup_extra_pick_title()}
	description={m.backup_pick_desc()}
	onpick={picked}
/>
