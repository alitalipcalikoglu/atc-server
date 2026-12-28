<script lang="ts">
	import { addressQuery } from '#lib/address-query.js';
	import BackupPlanSwitch from '#lib/components/backup/BackupPlanSwitch.svelte';
	import BackupTimeForm from '#lib/components/backup/BackupTimeForm.svelte';
	import FolderSearchIcon from '@lucide/svelte/icons/folder-search';
	import { enhance } from '$app/forms';
	import { toast } from '#lib/toast.js';
	import FormError from '#lib/components/app/FormError.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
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
	import type { BackupData, PlanView } from '#lib/server/backup/backup-view.js';
	import * as m from '#lib/paraglide/messages.js';
	import { syncForm } from '#lib/form-sync.svelte.js';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { FormSubmit } from '#lib/form-submit.svelte.js';
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';
	import XIcon from '@lucide/svelte/icons/x';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import LoadMore from '#lib/components/app/LoadMore.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RowIconButton from '#lib/components/app/RowIconButton.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import { matchesQuery } from '#lib/filter.js';
	import { shortList } from '#lib/short-list.js';
	import type { PauseChosen } from '#lib/backups.js';
	import PauseAddDialog from './PauseAddDialog.svelte';
	import { pauseKindLabel } from './pause-labels.js';
	/** Chosen rows shown at once; more with the list's end. */
	const PAUSE_LIST_STEP = 50;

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
	// what stops during a backup: the chosen ones only; the add window searches the rest
	let adding = $state(false);
	let pauseQuery = $state(addressQuery());
	let pauseShown = $state(PAUSE_LIST_STEP);
	const verbs = new RowActions();
	const chosen = $derived(data.pause.chosen);
	const chosenMatch = $derived(
		chosen.filter((c) => matchesQuery(pauseQuery, c.name, pauseKindLabel(c.kind)))
	);
	const pauseSummary = $derived.by(() => {
		const n = (k: PauseChosen['kind']) => chosen.filter((c) => c.kind === k).length;
		return m.backup_pause_summary({
			apps: n('app'),
			stacks: n('stack'),
			containers: n('container'),
			choices: data.pause.choices
		});
	});
	const takeOff = (c: PauseChosen): void =>
		void verbs.run(
			'planPause',
			{ target: c.target, value: 'false' },
			() => m.backup_pause_off({ name: c.name }),
			{ key: c.target }
		);
	const names = $derived(data.databases.map((d) => d.name));
</script>

{#snippet pauseName(c: PauseChosen)}
	<span class="flex min-w-0 flex-wrap items-center gap-2">
		<span class="min-w-0 break-words">{c.name}</span>
		{#if c.gone}<StatusBadge tone="warn" text={m.backup_pause_gone()} />{/if}
	</span>
{/snippet}

<PauseAddDialog bind:open={adding} />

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

	<SectionCard
		title={m.backup_pause_title()}
		description={m.backup_pause_desc({ minutes: PAUSE_LIMIT_MINUTES })}
		layout="rows"
	>
		{#snippet tools()}
			{#if chosen.length > 10}
				<SearchField
					id="pause-chosen-search"
					label={m.backup_pause_search()}
					count={chosen.length}
					bind:value={pauseQuery}
				/>
			{/if}
			<RefreshButton scope="backups" />
			{#if data.pause.choices > 0}
				<AddButton label={m.backup_pause_add()} onclick={() => (adding = true)} />
			{/if}
		{/snippet}
		{#if data.pause.live.length > 0}
			<div class="px-4 pt-3">
				<Notice tone="warn" title={m.backup_live_title()} testid="backup-live-copies">
					{m.backup_live_desc()}
					<ul class="mt-1 list-disc pl-5">
						{#each data.pause.live as l (`${l.kind}:${l.name}`)}
							<li class="wrap-anywhere">
								{m.backup_live_item({ name: l.name, services: l.services.join(', ') })}
							</li>
						{/each}
					</ul>
				</Notice>
			</div>
		{/if}
		{#if data.pause.choices === 0 && chosen.length === 0}
			<EmptyState title={m.backup_pause_none()} description={m.backup_pause_none_desc()} />
		{:else}
			<div class="px-4 py-3" data-testid="pause-summary"><Muted>{pauseSummary}</Muted></div>
			<RecordTable
				label={m.backup_pause_title()}
				testid="pause-chosen"
				items={chosenMatch.slice(0, pauseShown)}
				pageSize={Infinity}
				empty={{
					title: m.backup_pause_chosen_empty(),
					description: m.backup_pause_chosen_empty_desc()
				}}
				rowKey={(c: PauseChosen) => c.target}
				row={(c: PauseChosen) => ({ 'data-testid': 'pause-row', 'data-target': c.target })}
				columns={[
					{ label: m.backup_pause_col_name(), main: true, wrap: true, cell: pauseName },
					{
						label: m.backup_pause_col_kind(),
						hideBelow: 'sm',
						text: (c: PauseChosen) => pauseKindLabel(c.kind)
					}
				]}
			>
				{#snippet actions(c: PauseChosen)}
					<RowIconButton
						icon={XIcon}
						label={m.backup_pause_remove_label({ name: c.name })}
						title={m.backup_pause_remove()}
						disabled={verbs.busy(c.target)}
						onclick={() => takeOff(c)}
					/>
				{/snippet}
			</RecordTable>
			<LoadMore
				more={chosenMatch.length > pauseShown}
				load={() => {
					pauseShown += PAUSE_LIST_STEP;
					return Promise.resolve();
				}}
			/>
		{/if}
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
