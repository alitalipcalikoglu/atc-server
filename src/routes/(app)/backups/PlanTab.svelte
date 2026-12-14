<script lang="ts">
	import { page } from '$app/state';
	import { enhance } from '$app/forms';
	import { toast } from 'svelte-sonner';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import FormError from '#lib/components/app/FormError.svelte';
	import KeyValue from '#lib/components/app/KeyValue.svelte';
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
		presetCron,
		presetFor,
		retentionSummary,
		type PolicyField,
		type PolicyValues
	} from '#lib/backups.js';
	import { presetOptions } from '#lib/backup-labels.js';
	import { formatDateTime } from '#lib/format.js';
	import type { BackupData, PlanView } from '#lib/server/backup-view.js';
	import * as m from '#lib/paraglide/messages.js';
	import ToastForm from './ToastForm.svelte';

	let { data }: { data: BackupData } = $props();

	const plan = $derived(data.plan);
	const act = (name: string): string => actionUrl(page.url.search, name);

	let cron = $state('');
	let preset = $state('custom');
	let checkCron = $state('');
	let extraPaths = $state('');
	let exclude = $state('');
	let policy = $state<Record<PolicyField, string>>({
		keepLast: '',
		keepHourly: '',
		keepDaily: '',
		keepWeekly: '',
		keepMonthly: '',
		keepYearly: ''
	});
	let busy = $state(false);
	let error = $state<string | null>(null);
	let fieldErrors = $state<Record<string, string>>({});

	// the saved plan (or another tab's edit) refreshes the form
	$effect(() => {
		const p = plan;
		cron = p.cron;
		preset = presetFor(p.cron);
		checkCron = p.checkCron;
		extraPaths = p.extraPaths.join('\n');
		exclude = p.exclude.join('\n');
		for (const f of POLICY_FIELDS) policy[f] = String(p.policy[f]);
	});

	const numbers = $derived(
		Object.fromEntries(POLICY_FIELDS.map((f) => [f, Number(policy[f]) || 0])) as PolicyValues
	);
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
	const names = $derived(data.databases.map((d) => d.name));
</script>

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
		<Card.Title><h2>{m.backup_plan_title()}</h2></Card.Title>
		<Card.Description>{m.backup_plan_desc()}</Card.Description>
	</Card.Header>
	<Card.Content>
		<form
			method="POST"
			action={act('plan')}
			class="flex flex-col gap-4"
			data-testid="plan-form"
			use:enhance={() => {
				busy = true;
				error = null;
				fieldErrors = {};
				return async ({ result, update }) => {
					busy = false;
					const res = result.type === 'success' ? result.data : undefined;
					if (res?.ok) {
						await update({ reset: false });
						toast.success(m.backup_plan_saved());
					} else {
						error = typeof res?.error === 'string' ? res.error : m.backup_error_invalid();
						fieldErrors = (res?.fieldErrors as Record<string, string> | undefined) ?? {};
					}
				};
			}}
		>
			<FormError message={error ?? undefined} />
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
			<TextField
				id="plan-cron"
				name="cron"
				label={m.backup_cron_label()}
				help={cronHelp}
				error={fieldErrors.cron}
				bind:value={cron}
				required
			/>
			<TextField
				id="plan-check-cron"
				name="checkCron"
				label={m.backup_check_cron_label()}
				help={data.nextCheck
					? m.backup_check_cron_next({ time: formatDateTime(data.nextCheck) })
					: m.backup_check_cron_help()}
				error={fieldErrors.checkCron}
				bind:value={checkCron}
			/>
			<TextareaField
				id="plan-extra"
				name="extraPaths"
				label={m.backup_extra_label()}
				help={m.backup_extra_help()}
				error={fieldErrors.extraPaths}
				mono
				bind:value={extraPaths}
			/>
			<TextareaField
				id="plan-exclude"
				name="exclude"
				label={m.backup_exclude_label()}
				help={m.backup_exclude_help()}
				error={fieldErrors.exclude}
				mono
				bind:value={exclude}
			/>
			<div class="grid grid-cols-2 gap-4 md:grid-cols-3">
				{#each POLICY_FIELDS as f (f)}
					<NumberField
						id="plan-{f}"
						name={f}
						label={policyLabels[f]()}
						error={fieldErrors[f]}
						min={0}
						max={POLICY_MAX}
						bind:value={policy[f]}
						required
					/>
				{/each}
			</div>
			{#if fieldErrors.keepLast}
				<p class="text-sm text-destructive">{fieldErrors.keepLast}</p>
			{/if}
			<p class="text-sm text-muted-foreground" data-testid="retention-summary">
				{retentionSummary(numbers)}
			</p>
			<div class="flex justify-end">
				<LoadingButton type="submit" loading={busy} class="tap">
					{m.backup_plan_save()}
				</LoadingButton>
			</div>
		</form>
	</Card.Content>
</Card.Root>

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.backup_selection_title()}</h2></Card.Title>
		<Card.Description>{m.backup_selection_desc()}</Card.Description>
	</Card.Header>
	<Card.Content>
		<KeyValue
			items={[
				{ label: m.backup_selection_paths(), value: data.selection.paths.join(', '), mono: true },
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
	</Card.Content>
</Card.Root>
