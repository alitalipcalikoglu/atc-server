<script lang="ts">
	import BackupPlanSwitch from '#lib/components/backup/BackupPlanSwitch.svelte';
	import BackupTimeForm from '#lib/components/backup/BackupTimeForm.svelte';
	import FolderSearchIcon from '@lucide/svelte/icons/folder-search';
	import { enhance } from '$app/forms';
	import { toast } from 'svelte-sonner';
	import FormError from '#lib/components/app/FormError.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import { formatDateTime, formatDuration } from '#lib/format.js';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import PathPickerDialog from '#lib/components/app/PathPickerDialog.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import NumberField from '#lib/components/app/NumberField.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import { act } from '#lib/action-url.js';
	import {
		PAUSE_LIMIT_MINUTES,
		POLICY_FIELDS,
		POLICY_MAX,
		retentionPresetFor,
		retentionPresetPolicy,
		retentionSummary,
		type PolicyField,
		type PolicyValues
	} from '#lib/backups.js';
	import { retentionPresetOptions } from '#lib/backup-labels.js';
	import type { BackupData, PlanView } from '#lib/server/backup-view.js';
	import * as m from '#lib/paraglide/messages.js';
	import { syncForm } from '#lib/form-sync.svelte.js';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { FormSubmit } from '#lib/form-submit.svelte.js';
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';

	let { data }: { data: BackupData } = $props();

	const plan = $derived(data.plan);

	// The plan is edited in sections (the time one is BackupTimeForm), each its own form and save button, all posting to the
	// same action: a field that is not posted keeps its saved value.
	type Section = 'scope' | 'retention';
	const section = (done: () => string): FormSubmit =>
		new FormSubmit({ onok: () => toast.success(done()) });
	const forms: Record<Section, FormSubmit> = {
		scope: section(m.backup_scope_saved),
		retention: section(m.backup_retention_saved)
	};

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
	let policy = $state<Record<PolicyField, string>>({
		keepLast: '',
		keepHourly: '',
		keepDaily: '',
		keepWeekly: '',
		keepMonthly: '',
		keepYearly: ''
	});

	// the saved plan (or another tab's edit) refreshes every section
	syncForm(
		() => plan,
		(p) => {
			extraPaths = p.extraPaths.join('\n');
			exclude = p.exclude.join('\n');
			for (const f of POLICY_FIELDS) policy[f] = String(p.policy[f]);
		}
	);

	const numbers = $derived(
		Object.fromEntries(POLICY_FIELDS.map((f) => [f, Number(policy[f]) || 0])) as PolicyValues
	);
	const retentionPreset = $derived(retentionPresetFor(numbers));
	const applyRetentionPreset = (id: string) => {
		const values = retentionPresetPolicy(id);
		if (values) for (const f of POLICY_FIELDS) policy[f] = String(values[f]);
	};
	const policyTexts: Record<PolicyField, [label: () => string, help: () => string]> = {
		keepLast: [m.backup_policy_last, m.backup_policy_last_help],
		keepHourly: [m.backup_policy_hourly, m.backup_policy_hourly_help],
		keepDaily: [m.backup_policy_daily, m.backup_policy_daily_help],
		keepWeekly: [m.backup_policy_weekly, m.backup_policy_weekly_help],
		keepMonthly: [m.backup_policy_monthly, m.backup_policy_monthly_help],
		keepYearly: [m.backup_policy_yearly, m.backup_policy_yearly_help]
	};
	const flags: {
		flag: 'includeData' | 'includeApps' | 'includeSites' | 'includeDatabases' | 'includeDocker';
		label: () => string;
		desc: () => string;
	}[] = [
		{ flag: 'includeData', label: m.backup_src_data, desc: m.backup_src_data_desc },
		{ flag: 'includeApps', label: m.backup_src_apps, desc: m.backup_src_apps_desc },
		{ flag: 'includeSites', label: m.backup_src_sites, desc: m.backup_src_sites_desc },
		{ flag: 'includeDatabases', label: m.backup_src_databases, desc: m.backup_src_databases_desc },
		{ flag: 'includeDocker', label: m.backup_src_docker, desc: m.backup_src_docker_desc }
	];
	const flagValue = (p: PlanView, f: (typeof flags)[number]['flag']): boolean => p[f];
	const kindLabels: Record<BackupData['pausable'][number]['kind'], () => string> = {
		app: m.backup_pause_app,
		stack: m.backup_pause_stack,
		container: m.backup_pause_container
	};
	const names = $derived(data.databases.map((d) => d.name));
</script>

<CardGrid>
	<SectionCard
		title={m.backup_schedule_title()}
		description={m.backup_schedule_desc()}
		layout="rows"
	>
		<BackupPlanSwitch enabled={plan.enabled} />
		{#each flags as f (f.flag)}
			<SwitchRow
				label={f.label()}
				description={f.desc()}
				checked={flagValue(plan, f.flag)}
				live={{
					action: 'planFlag',
					fields: (on) => ({ flag: f.flag, value: String(on) }),
					done: () => m.backup_source_saved({ name: f.label() })
				}}
			/>
		{/each}
	</SectionCard>

	<SectionCard title={m.backup_time_title()} description={m.backup_time_desc()}>
		<BackupTimeForm
			cron={plan.cron}
			checkCron={plan.checkCron}
			nextRuns={data.nextRuns}
			nextCheck={data.nextCheck}
		/>
	</SectionCard>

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
			use:enhance={forms.scope.enhance}
		>
			<FormError message={forms.scope.error ?? undefined} />
			<TextareaField
				id="plan-extra"
				name="extraPaths"
				label={m.backup_extra_label()}
				help={m.backup_extra_help()}
				error={forms.scope.fieldErrors.extraPaths}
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
				error={forms.scope.fieldErrors.exclude}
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
				<LoadingButton type="submit" loading={forms.scope.busy} class="tap">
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
								? names.join(', ')
								: m.backup_selection_none()
							: m.backup_selection_off()
					},
					{
						label: m.backup_selection_stacks(),
						value: plan.includeDocker
							? data.stacks.length > 0
								? data.stacks
										.map((s) =>
											s.store
												? m.backup_selection_store_app({ name: s.store, stack: s.name })
												: s.name
										)
										.join(', ')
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

	<SectionCard
		title={m.backup_pause_title()}
		description={m.backup_pause_desc({ minutes: PAUSE_LIMIT_MINUTES })}
		layout="rows"
	>
		{#if data.pausable.length === 0}
			<EmptyState title={m.backup_pause_none()} description={m.backup_pause_none_desc()} />
		{/if}
		{#each data.pausable as p (p.target)}
			<SwitchRow
				label={p.name}
				description={kindLabels[p.kind]()}
				checked={p.on}
				live={{
					action: 'planPause',
					fields: (on) => ({ target: p.target, value: String(on) }),
					done: (on) =>
						on ? m.backup_pause_on({ name: p.name }) : m.backup_pause_off({ name: p.name })
				}}
			/>
		{/each}
		{#if data.downtime}
			<div class="px-4 py-3" data-testid="backup-downtime">
				<Muted>
					{m.backup_pause_last({
						time: formatDateTime(data.downtime.at),
						duration: formatDuration(data.downtime.seconds)
					})}
				</Muted>
			</div>
		{/if}
	</SectionCard>

	<SectionCard title={m.backup_retention_title()} description={m.backup_retention_desc()}>
		<form
			method="POST"
			action={act('plan')}
			class="flex flex-col gap-4"
			data-testid="plan-retention-form"
			use:enhance={forms.retention.enhance}
		>
			<FormError message={forms.retention.error ?? undefined} />
			<SelectField
				id="plan-retention-preset"
				name="retentionPreset"
				label={m.backup_retention_preset_label()}
				options={retentionPresetOptions()}
				bind:value={() => retentionPreset, applyRetentionPreset}
			/>
			<div class="grid grid-cols-2 gap-4 md:grid-cols-3">
				{#each POLICY_FIELDS as f (f)}
					<NumberField
						id="plan-{f}"
						name={f}
						label={policyTexts[f][0]()}
						help={policyTexts[f][1]()}
						error={forms.retention.fieldErrors[f]}
						min={0}
						max={POLICY_MAX}
						bind:value={policy[f]}
						required
					/>
				{/each}
			</div>
			{#if forms.retention.fieldErrors.keepLast}
				<p class="text-sm text-destructive">{forms.retention.fieldErrors.keepLast}</p>
			{/if}
			<p class="rounded-md bg-muted px-3 py-2 text-sm" data-testid="retention-summary">
				{retentionSummary(numbers)}
			</p>
			<div class="flex justify-end">
				<LoadingButton type="submit" loading={forms.retention.busy} class="tap">
					{m.backup_retention_save()}
				</LoadingButton>
			</div>
		</form>
	</SectionCard>
</CardGrid>

<PathPickerDialog
	bind:open={() => picker !== null, (v) => (v ? undefined : (picker = null))}
	title={picker === 'exclude' ? m.backup_exclude_pick_title() : m.backup_extra_pick_title()}
	description={m.backup_pick_desc()}
	onpick={picked}
/>
