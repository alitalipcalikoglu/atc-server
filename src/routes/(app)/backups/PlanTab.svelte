<script lang="ts">
	import FolderSearchIcon from '@lucide/svelte/icons/folder-search';
	import { page } from '$app/state';
	import { enhance } from '$app/forms';
	import type { SubmitFunction } from './$types';
	import { toast } from 'svelte-sonner';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import FormError from '#lib/components/app/FormError.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import PathPickerDialog from '#lib/components/app/PathPickerDialog.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import NumberField from '#lib/components/app/NumberField.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import { actionUrl } from '#lib/action-url.js';
	import {
		POLICY_FIELDS,
		POLICY_MAX,
		checkPresetCron,
		checkPresetFor,
		presetCron,
		presetFor,
		retentionPresetFor,
		retentionPresetPolicy,
		retentionSummary,
		type PolicyField,
		type PolicyValues
	} from '#lib/backups.js';
	import { checkPresetOptions, presetOptions, retentionPresetOptions } from '#lib/backup-labels.js';
	import { formatDateTime } from '#lib/format.js';
	import type { BackupData, PlanView } from '#lib/server/backup-view.js';
	import * as m from '#lib/paraglide/messages.js';
	import ToastForm from './ToastForm.svelte';
	import { syncForm } from '#lib/form-sync.svelte.js';

	let { data }: { data: BackupData } = $props();

	const plan = $derived(data.plan);
	const act = (name: string): string => actionUrl(page.url.search, name);

	// The plan is edited in three sections, each its own form and save button, all posting to the
	// same action: a field that is not posted keeps its saved value.
	type Section = 'time' | 'scope' | 'retention';
	type SectionState = { busy: boolean; error: string | null; fieldErrors: Record<string, string> };
	const blank = (): SectionState => ({ busy: false, error: null, fieldErrors: {} });
	let forms = $state<Record<Section, SectionState>>({
		time: blank(),
		scope: blank(),
		retention: blank()
	});
	const saved: Record<Section, () => string> = {
		time: m.backup_time_saved,
		scope: m.backup_scope_saved,
		retention: m.backup_retention_saved
	};
	const enhancer =
		(section: Section): SubmitFunction =>
		() => {
			forms[section] = { busy: true, error: null, fieldErrors: {} };
			return async ({ result, update }) => {
				const res = result.type === 'success' ? result.data : undefined;
				if (res?.ok) {
					await update({ reset: false });
					forms[section] = blank();
					toast.success(saved[section]());
				} else {
					forms[section] = {
						busy: false,
						error: typeof res?.error === 'string' ? res.error : m.backup_error_invalid(),
						fieldErrors: res?.fieldErrors ?? {}
					};
				}
			};
		};

	let cron = $state('');
	let preset = $state('custom');
	let checkCron = $state('');
	let checkPreset = $state('custom');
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
			cron = p.cron;
			preset = presetFor(p.cron);
			checkCron = p.checkCron;
			checkPreset = checkPresetFor(p.checkCron);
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
	const policyLabels: Record<PolicyField, () => string> = {
		keepLast: m.backup_policy_last,
		keepHourly: m.backup_policy_hourly,
		keepDaily: m.backup_policy_daily,
		keepWeekly: m.backup_policy_weekly,
		keepMonthly: m.backup_policy_monthly,
		keepYearly: m.backup_policy_yearly
	};
	const flags: {
		flag: 'includeData' | 'includeApps' | 'includeSites' | 'includeDatabases';
		label: () => string;
		desc: () => string;
	}[] = [
		{ flag: 'includeData', label: m.backup_src_data, desc: m.backup_src_data_desc },
		{ flag: 'includeApps', label: m.backup_src_apps, desc: m.backup_src_apps_desc },
		{ flag: 'includeSites', label: m.backup_src_sites, desc: m.backup_src_sites_desc },
		{ flag: 'includeDatabases', label: m.backup_src_databases, desc: m.backup_src_databases_desc }
	];
	const flagValue = (p: PlanView, f: (typeof flags)[number]['flag']): boolean => p[f];
	const cronHelp = $derived(
		data.nextRuns.length > 0
			? m.backup_cron_next({ times: data.nextRuns.map(formatDateTime).join(', ') })
			: m.backup_cron_help()
	);
	const checkHelp = $derived(
		data.nextCheck
			? m.backup_check_cron_next({ time: formatDateTime(data.nextCheck) })
			: m.backup_check_cron_help()
	);
	const names = $derived(data.databases.map((d) => d.name));
</script>

<CardGrid>
	<Card.Root>
		<Card.Header>
			<Card.Title><h2>{m.backup_schedule_title()}</h2></Card.Title>
			<Card.Description>{m.backup_schedule_desc()}</Card.Description>
		</Card.Header>
		<Card.Content class="divide-y">
			<ToastForm
				action={act('planFlag')}
				fields={{ flag: 'enabled', value: String(!plan.enabled) }}
				onsuccess={() =>
					toast.success(plan.enabled ? m.backup_schedule_on() : m.backup_schedule_off())}
			>
				{#snippet children({ busy: pending, submit }: { busy: boolean; submit: () => void })}
					<SettingRow
						label={m.backup_schedule_switch()}
						description={m.backup_schedule_switch_desc()}
					>
						{#snippet control()}
							<Switch
								bind:checked={() => plan.enabled, () => submit()}
								disabled={pending}
								aria-label={m.backup_schedule_switch()}
							/>
						{/snippet}
					</SettingRow>
				{/snippet}
			</ToastForm>
			{#each flags as f (f.flag)}
				<ToastForm
					action={act('planFlag')}
					fields={{ flag: f.flag, value: String(!flagValue(plan, f.flag)) }}
					onsuccess={() => toast.success(m.backup_source_saved({ name: f.label() }))}
				>
					{#snippet children({ busy: pending, submit }: { busy: boolean; submit: () => void })}
						<SettingRow label={f.label()} description={f.desc()}>
							{#snippet control()}
								<Switch
									bind:checked={() => flagValue(plan, f.flag), () => submit()}
									disabled={pending}
									aria-label={f.label()}
								/>
							{/snippet}
						</SettingRow>
					{/snippet}
				</ToastForm>
			{/each}
		</Card.Content>
	</Card.Root>

	<Card.Root>
		<Card.Header>
			<Card.Title><h2>{m.backup_time_title()}</h2></Card.Title>
			<Card.Description>{m.backup_time_desc()}</Card.Description>
		</Card.Header>
		<Card.Content>
			<form
				method="POST"
				action={act('plan')}
				class="flex flex-col gap-4"
				data-testid="plan-time-form"
				use:enhance={enhancer('time')}
			>
				<FormError message={forms.time.error ?? undefined} />
				<SelectField
					id="plan-preset"
					name="cronPreset"
					label={m.backup_preset_label()}
					options={presetOptions()}
					bind:value={
						() => preset,
						(v) => {
							preset = v;
							const c = presetCron(v);
							if (c) cron = c;
						}
					}
				/>
				{#if preset === 'custom'}
					<TextField
						id="plan-cron"
						name="cron"
						label={m.backup_cron_label()}
						help={cronHelp}
						error={forms.time.fieldErrors.cron}
						bind:value={cron}
						required
					/>
				{:else}
					<input type="hidden" name="cron" value={cron} />
					<p class="text-sm text-muted-foreground" data-testid="cron-next">{cronHelp}</p>
				{/if}
				<SelectField
					id="plan-check-preset"
					name="checkPreset"
					label={m.backup_check_preset_label()}
					options={checkPresetOptions()}
					bind:value={
						() => checkPreset,
						(v) => {
							checkPreset = v;
							const c = checkPresetCron(v);
							if (c !== undefined) checkCron = c;
						}
					}
				/>
				{#if checkPreset === 'custom'}
					<TextField
						id="plan-check-cron"
						name="checkCron"
						label={m.backup_check_cron_label()}
						help={checkHelp}
						error={forms.time.fieldErrors.checkCron}
						bind:value={checkCron}
					/>
				{:else}
					<input type="hidden" name="checkCron" value={checkCron} />
					{#if checkCron}
						<p class="text-sm text-muted-foreground" data-testid="check-next">{checkHelp}</p>
					{/if}
				{/if}
				<div class="flex justify-end">
					<LoadingButton type="submit" loading={forms.time.busy} class="tap">
						{m.backup_time_save()}
					</LoadingButton>
				</div>
			</form>
		</Card.Content>
	</Card.Root>

	<Card.Root>
		<Card.Header>
			<Card.Title><h2>{m.backup_scope_title()}</h2></Card.Title>
			<Card.Description>{m.backup_scope_desc()}</Card.Description>
		</Card.Header>
		<Card.Content class="flex flex-col gap-6">
			<form
				method="POST"
				action={act('plan')}
				class="flex flex-col gap-4"
				data-testid="plan-scope-form"
				use:enhance={enhancer('scope')}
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
							label: m.backup_selection_excludes(),
							value: data.selection.exclude.join(', '),
							mono: true
						}
					]}
				/>
			</div>
		</Card.Content>
	</Card.Root>

	<Card.Root>
		<Card.Header>
			<Card.Title><h2>{m.backup_retention_title()}</h2></Card.Title>
			<Card.Description>{m.backup_retention_desc()}</Card.Description>
		</Card.Header>
		<Card.Content>
			<form
				method="POST"
				action={act('plan')}
				class="flex flex-col gap-4"
				data-testid="plan-retention-form"
				use:enhance={enhancer('retention')}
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
							label={policyLabels[f]()}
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
		</Card.Content>
	</Card.Root>
</CardGrid>

<PathPickerDialog
	bind:open={() => picker !== null, (v) => (v ? undefined : (picker = null))}
	title={picker === 'exclude' ? m.backup_exclude_pick_title() : m.backup_extra_pick_title()}
	description={m.backup_pick_desc()}
	onpick={picked}
/>
